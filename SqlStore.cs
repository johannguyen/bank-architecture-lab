using System.Data;
using Microsoft.Data.SqlClient;

sealed class SqlStore(string connectionString)
{
    public async Task<T> Use<T>(Func<SqlConnection, Task<T>> work, CancellationToken ct)
    {
        await using var c = new SqlConnection(connectionString);
        await c.OpenAsync(ct);
        return await work(c);
    }

    private Task<T> Write<T>(Func<SqlConnection, SqlTransaction, Task<T>> work, CancellationToken ct) =>
        Use(async c =>
        {
            await using var t = (SqlTransaction)await c.BeginTransactionAsync(ct);
            // One logical lock per database for this two-account lab. Not a production scaling strategy.
            await Execute(c, t, """
                DECLARE @result int;
                EXEC @result = sp_getapplock @Resource='BankingLabWrite', @LockMode='Exclusive',
                    @LockOwner='Transaction', @LockTimeout=5000;
                IF @result < 0 THROW 51000, 'Could not acquire the database write lock.', 1;
                """, ct);
            var result = await work(c,t);
            await t.CommitAsync(ct);
            return result;
        }, ct);

    private static SqlCommand Command(SqlConnection c, SqlTransaction? t, string sql,
        (string Name, object Value)[] parameters)
    {
        var cmd = new SqlCommand(sql, c, t);
        foreach (var (name, value) in parameters)
        {
            if (value is string text) cmd.Parameters.Add(name, SqlDbType.VarChar, Math.Max(1, text.Length)).Value = text;
            else cmd.Parameters.AddWithValue(name, value);
        }
        return cmd;
    }

    public static async Task<int> Execute(SqlConnection c, SqlTransaction? t, string sql, CancellationToken ct,
        params (string Name, object Value)[] parameters)
    {
        await using var cmd = Command(c,t,sql,parameters);
        return await cmd.ExecuteNonQueryAsync(ct);
    }

    private static async Task<List<T>> Query<T>(SqlConnection c, SqlTransaction? t, string sql,
        Func<SqlDataReader,T> read, CancellationToken ct, params (string Name, object Value)[] parameters)
    {
        await using var cmd = Command(c,t,sql,parameters);
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        var list = new List<T>();
        while (await reader.ReadAsync(ct)) list.Add(read(reader));
        return list;
    }

    private const string TransferColumns = """
        SELECT t.Id,t.Amount,t.Mode,t.State,t.Restored,t.CreatedAt,t.Deadline,o.State
        FROM dbo.Transfers t JOIN dbo.Outbox o ON t.Id=o.TransferId
        """;

    private static Transfer ReadTransfer(SqlDataReader r) => new(r.GetGuid(0),r.GetInt64(1),r.GetString(2),
        r.GetString(3),r.GetBoolean(4),DateTime.SpecifyKind(r.GetDateTime(5),DateTimeKind.Utc),
        DateTime.SpecifyKind(r.GetDateTime(6),DateTimeKind.Utc),r.GetString(7));

    public Task<Transfer?> Find(Guid id, CancellationToken ct) => Use(async c =>
        (await Query(c,null,TransferColumns + " WHERE t.Id=@id",ReadTransfer,ct,("@id",id))).SingleOrDefault(), ct);

    public Task<object> Dashboard(CancellationToken ct) => Use<object>(async c => new
    {
        accounts = await Query(c,null,"SELECT Id,Posted,Reserved FROM dbo.Accounts ORDER BY Id",
            r => new { id=r.GetString(0), posted=r.GetInt64(1), reserved=r.GetInt64(2),
                available=r.GetInt64(1)-r.GetInt64(2) },ct),
        transfers = await Query(c,null,TransferColumns + " ORDER BY t.CreatedAt DESC OFFSET 0 ROWS FETCH NEXT 50 ROWS ONLY",ReadTransfer,ct),
        journal = await Query(c,null, """
            SELECT TOP (100) TransferId,Kind,Debit,Credit,Amount FROM dbo.Journal ORDER BY Number DESC
            """, r => new { transferId=r.GetGuid(0), kind=r.GetString(1), debit=r.GetString(2),
            credit=r.GetString(3), amount=r.GetInt64(4) },ct)
    },ct);

    public Task<CreateResult> Create(Guid key, TransferRequest request, CancellationToken ct) =>
        Write(async (c,t) =>
        {
            var prior = (await Query(c,t,TransferColumns + " WHERE t.RequestKey=@key",ReadTransfer,ct,("@key",key))).SingleOrDefault();
            if (prior is not null)
                return prior.Amount==request.Amount && prior.Mode==request.Mode
                    ? new CreateResult(prior.Id,true)
                    : new CreateResult(Guid.Empty,false,"Key already used with a different payload.");
            var reserved = await Execute(c,t,"""
                UPDATE dbo.Accounts SET Reserved=Reserved+@amount
                WHERE Id='alice' AND Posted-Reserved>=@amount
                """,ct,("@amount",request.Amount));
            if (reserved!=1) return new CreateResult(Guid.Empty,false,"Insufficient available funds.");
            var id = Guid.NewGuid();
            await Execute(c,t,"""
                INSERT dbo.Transfers(Id,RequestKey,Amount,Mode,Deadline)
                    VALUES(@id,@key,@amount,@mode,DATEADD(second,10,SYSUTCDATETIME()));
                INSERT dbo.Outbox(TransferId) VALUES(@id);
                """,ct,("@id",id),("@key",key),("@amount",request.Amount),("@mode",request.Mode!));
            return new CreateResult(id,false);
        },ct);

    public Task<List<Transfer>> Pending(CancellationToken ct) => Use(c =>
        Query(c,null,TransferColumns + " WHERE t.State IN ('Pending','RestoredUnconfirmed','Settled') AND (t.State<>'Settled' OR t.CreatedAt>DATEADD(day,-1,SYSUTCDATETIME())) ORDER BY CASE WHEN t.State='Settled' THEN 1 ELSE 0 END,t.CreatedAt",
            ReadTransfer,ct), ct);

    public Task<bool> Claim(Guid id, CancellationToken ct) => Write(async(c,t) =>
        await Execute(c,t,"""
            UPDATE o SET State='Attempted',LeaseUntil=DATEADD(second,4,SYSUTCDATETIME())
            FROM dbo.Outbox o JOIN dbo.Transfers p ON o.TransferId=p.Id
            WHERE o.TransferId=@id AND p.State='Pending' AND p.Deadline>SYSUTCDATETIME()
              AND (o.State='Ready' OR (o.State='Attempted' AND o.LeaseUntil<=SYSUTCDATETIME()))
            """,ct,("@id",id))==1,ct);

    public Task<int> RestoreExpired(CancellationToken ct) => Write((c,t) => Execute(c,t,"""
        DECLARE @expired TABLE(Id uniqueidentifier, Amount bigint);
        UPDATE dbo.Transfers SET State='RestoredUnconfirmed',Restored=1
        OUTPUT inserted.Id,inserted.Amount INTO @expired
        WHERE State='Pending' AND Deadline<=SYSUTCDATETIME();
        UPDATE dbo.Accounts SET Reserved=Reserved-COALESCE((SELECT SUM(Amount) FROM @expired),0)
        WHERE Id='alice';
        UPDATE o SET State='Final' FROM dbo.Outbox o JOIN @expired e ON e.Id=o.TransferId WHERE o.State='Ready';
        """,ct),ct);

    public Task<int> Apply(RailReport report, CancellationToken ct) => Write(async(c,t) =>
    {
        var p = (await Query(c,t,TransferColumns + " WHERE t.Id=@id",ReadTransfer,ct,("@id",report.Id))).SingleOrDefault();
        if (p is null || p.Amount!=report.Amount) throw new InvalidOperationException("Unmatched rail report.");
        if (p.State is "Returned" or "Rejected") return 0;
        var amount = p.Amount;
        if (report.State is "Settled" or "Returned" && p.State is "Pending" or "RestoredUnconfirmed")
        {
            if (!p.Restored)
                await Execute(c,t,"UPDATE dbo.Accounts SET Posted=Posted-@n,Reserved=Reserved-@n WHERE Id='alice'",ct,("@n",amount));
            await Execute(c,t,"UPDATE dbo.Accounts SET Posted=Posted+@n WHERE Id='bob'",ct,("@n",amount));
            await Post(c,t,p.Id,"Settlement",p.Restored?"LateSettlementReview":"AliceDeposit","BankASettlementCash",amount,ct);
            await Post(c,t,p.Id,"Incoming","BankBSettlementCash","BobDeposit",amount,ct);
            await SetState(c,t,p.Id,"Settled",ct);
        }
        if (report.State=="Returned")
        {
            if (!p.Restored)
                await Execute(c,t,"UPDATE dbo.Accounts SET Posted=Posted+@n WHERE Id='alice'",ct,("@n",amount));
            await Execute(c,t,"UPDATE dbo.Accounts SET Posted=Posted-@n WHERE Id='bob'",ct,("@n",amount));
            await Post(c,t,p.Id,"ReturnCredit","BankASettlementCash",p.Restored?"LateSettlementReview":"AliceDeposit",amount,ct);
            await Post(c,t,p.Id,"ReturnDebit","BobDeposit","BankBSettlementCash",amount,ct);
            await SetState(c,t,p.Id,"Returned",ct);
        }
        if (report.State=="Rejected" && p.State is "Pending" or "RestoredUnconfirmed")
        {
            if (!p.Restored)
                await Execute(c,t,"UPDATE dbo.Accounts SET Reserved=Reserved-@n WHERE Id='alice'",ct,("@n",amount));
            await SetState(c,t,p.Id,"Rejected",ct);
        }
        return 1;
    },ct);

    private static Task<int> Post(SqlConnection c, SqlTransaction t, Guid id, string kind, string debit, string credit,
        long n, CancellationToken ct) => Execute(c,t,
        "INSERT dbo.Journal(TransferId,Kind,Debit,Credit,Amount) VALUES(@id,@kind,@debit,@credit,@n)",ct,
        ("@id",id),("@kind",kind),("@debit",debit),("@credit",credit),("@n",n));

    private static Task<int> SetState(SqlConnection c, SqlTransaction t, Guid id, string state, CancellationToken ct) =>
        Execute(c,t,"UPDATE dbo.Transfers SET State=@s WHERE Id=@id; UPDATE dbo.Outbox SET State='Final' WHERE TransferId=@id;",
            ct,("@id",id),("@s",state));

    private record Instruction(long Amount, string Mode, string Result, DateTime VisibleAfter, bool Returned);
    private static async Task<Instruction?> ReadInstruction(SqlConnection c, SqlTransaction? t, Guid id, CancellationToken ct) =>
        (await Query(c,t,"SELECT Amount,Mode,Result,VisibleAfter,Returned FROM dbo.Instructions WHERE Id=@id",
            r=> new Instruction(r.GetInt64(0),r.GetString(1),r.GetString(2),r.GetDateTime(3),r.GetBoolean(4)),ct,("@id",id))).SingleOrDefault();

    private static RailReport Report(Guid id, Instruction row) => new(id,row.Amount,
        row.VisibleAfter>DateTime.UtcNow ? "Pending" : row.Returned ? "Returned" : row.Result);

    public Task<RailReport?> SendToRail(Guid id, RailOrder request, CancellationToken ct) => Write<RailReport?>(async(c,t) =>
    {
        var row = await ReadInstruction(c,t,id,ct);
        if (row is not null)
            return row.Amount==request.Amount && row.Mode==request.Mode ? Report(id,row) : null;
        var result = request.Mode=="reject" ? "Rejected" : "Settled";
        if (result=="Settled")
        {
            var debited = await Execute(c,t,
                "UPDATE dbo.Liquidity SET Balance=Balance-@n WHERE Id='A' AND Balance>=@n",ct,("@n",request.Amount));
            if (debited!=1) result="Rejected";
            else await Execute(c,t,"UPDATE dbo.Liquidity SET Balance=Balance+@n WHERE Id='B'",ct,("@n",request.Amount));
        }
        await Execute(c,t,"""
            INSERT dbo.Instructions(Id,Amount,Mode,Result,VisibleAfter)
            VALUES(@id,@n,@mode,@result,DATEADD(second,@delay,SYSUTCDATETIME()))
            """,ct,("@id",id),("@n",request.Amount),("@mode",request.Mode),("@result",result),
            ("@delay",request.Mode=="late" && result=="Settled" ? 13 : 0));
        return Report(id,(await ReadInstruction(c,t,id,ct))!);
    },ct);

    public Task<RailReport?> RailStatus(Guid id, CancellationToken ct) => Use(async c =>
        await ReadInstruction(c,null,id,ct) is {} p ? Report(id,p) : null,ct);

    public Task<RailReport?> ReturnOnRail(Guid id, CancellationToken ct) => Write<RailReport?>(async(c,t) =>
    {
        var row = await ReadInstruction(c,t,id,ct);
        if (row is null || row.Result!="Settled" || row.VisibleAfter>DateTime.UtcNow) return null;
        if (!row.Returned)
            await Execute(c,t,"""
              UPDATE dbo.Liquidity SET Balance=Balance+@n WHERE Id='A';
              UPDATE dbo.Liquidity SET Balance=Balance-@n WHERE Id='B';
              UPDATE dbo.Instructions SET Returned=1 WHERE Id=@id;
              """,ct,("@n",row.Amount),("@id",id));
        return new RailReport(id,row.Amount,"Returned");
    },ct);
}
