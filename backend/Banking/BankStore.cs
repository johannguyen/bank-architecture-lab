using Microsoft.Data.SqlClient;

using static SqlDatabase;

public sealed partial class BankStore(SqlDatabase db)
{
    private const string TransferColumns = """
        SELECT t.Id,t.Amount,t.Mode,t.State,t.Restored,t.CreatedAt,t.Deadline,o.State,t.FromId,t.ToId,a.AccountNumber,b.AccountNumber,a.BankSide,b.BankSide
        FROM dbo.Transfers t JOIN dbo.Outbox o ON t.Id=o.TransferId
        JOIN dbo.Accounts a ON a.Id=t.FromId JOIN dbo.Accounts b ON b.Id=t.ToId
        """;

    private static Transfer ReadTransfer(SqlDataReader r) => new(r.GetGuid(0),r.GetInt64(1),r.GetString(2),
        r.GetString(3),r.GetBoolean(4),DateTime.SpecifyKind(r.GetDateTime(5),DateTimeKind.Utc),
        DateTime.SpecifyKind(r.GetDateTime(6),DateTimeKind.Utc),r.GetString(7),
        r.GetString(8),r.GetString(9),r.GetInt64(10),r.GetInt64(11),r.GetString(12),r.GetString(13));

    public Task<Transfer?> Find(Guid id, CancellationToken ct) => db.Use(async c =>
        (await Query(c,null,TransferColumns + " WHERE t.Id=@id",ReadTransfer,ct,("@id",id))).SingleOrDefault(), ct);

    public Task<Transfer?> FindFor(Guid id, string owner, bool sourceOnly, CancellationToken ct) => db.Use(async c =>
        (await Query(c,null,TransferColumns + " WHERE t.Id=@id AND (a.OwnerKey=@owner OR (@sourceOnly=0 AND b.OwnerKey=@owner))",
            ReadTransfer,ct,("@id",id),("@owner",owner),("@sourceOnly",sourceOnly))).SingleOrDefault(),ct);

    private const string AccountColumns = "SELECT Id, AccountNumber, CustomerName, BankSide, Posted, Reserved FROM dbo.Accounts";
    private static Account ReadAccount(SqlDataReader r) => new(r.GetString(0),r.GetInt64(1),r.GetString(2),
        r.GetString(3),r.GetInt64(4),r.GetInt64(5));

    public Task<Account?> GetAccount(long number, string owner, CancellationToken ct) => db.Use(async c =>
        (await Query(c,null,AccountColumns+" WHERE AccountNumber=@number AND OwnerKey=@owner",ReadAccount,ct,("@number",number),("@owner",owner))).SingleOrDefault(),ct);

    public Task<Account> CreateAccount(NewAccount account, string owner, CancellationToken ct) => db.Write(async(c,t) =>
    {
        var id = Guid.NewGuid().ToString("N")[..16];
        // The sequence is not rolled back; gaps are valid and account numbers are never reused.
        await Execute(c,t,"""
            INSERT dbo.Accounts(Id,Posted,AccountNumber,CustomerName,BankSide,OwnerKey)
            VALUES(@id,@opening,NEXT VALUE FOR dbo.AccountNumberSequence,@name,@bank,@owner)
            """,ct,("@id",id),("@opening",account.StartingAmount),("@name",account.Name!.Trim()),("@bank",account.Bank!),("@owner",owner));
        return (await Query(c,t,AccountColumns+" WHERE Id=@id",ReadAccount,ct,("@id",id))).Single();
    },ct);

    public Task<List<Account>> ListAccounts(long after, int take, string owner, CancellationToken ct) => db.Use(c =>
        Query(c, null, AccountColumns + " WHERE OwnerKey=@owner AND AccountNumber>@after ORDER BY AccountNumber OFFSET 0 ROWS FETCH NEXT @take ROWS ONLY",
            ReadAccount, ct, ("@after", after), ("@take", take),("@owner",owner)), ct);

    public Task<object> Dashboard(string owner, bool includeJournal, CancellationToken ct) => db.Use<object>(async c =>
    {
        var accounts = await Query(c,null,AccountColumns+" WHERE OwnerKey=@owner ORDER BY AccountNumber",ReadAccount,ct,("@owner",owner));
        var transfers = await Query(c,null,TransferColumns + " WHERE a.OwnerKey=@owner OR b.OwnerKey=@owner ORDER BY t.CreatedAt DESC OFFSET 0 ROWS FETCH NEXT 50 ROWS ONLY",ReadTransfer,ct,("@owner",owner));
        if (!includeJournal) return new { accounts, transfers };
        var journal = await Query(c,null, """
            SELECT TOP (100) j.TransferId,j.Kind,j.Debit,j.Credit,j.Amount
            FROM dbo.Journal j JOIN dbo.Transfers t ON t.Id=j.TransferId
            JOIN dbo.Accounts a ON a.Id=t.FromId JOIN dbo.Accounts b ON b.Id=t.ToId
            WHERE (a.OwnerKey=@owner AND j.Kind IN ('Settlement','ReturnCredit'))
               OR (b.OwnerKey=@owner AND j.Kind IN ('Incoming','ReturnDebit'))
            ORDER BY j.Number DESC
            """, r => new { transferId=r.GetGuid(0), kind=r.GetString(1), debit=r.GetString(2),
            credit=r.GetString(3), amount=r.GetInt64(4) },ct,("@owner",owner));
        return new { accounts, transfers, journal };
    },ct);

    public Task<CreateResult> Create(Guid key, TransferRequest request, string owner, CancellationToken ct) =>
        db.Use(async c => (await Query(c,null,
            "EXEC dbo.CreateBankTransfer @key,@amount,@mode,@from,@to,@owner",
            r => new CreateResult(r.IsDBNull(0) ? Guid.Empty : r.GetGuid(0), r.GetBoolean(1),
                r.IsDBNull(2) ? null : r.GetString(2)),ct,("@key",key),("@amount",request.Amount),
            ("@mode",request.Mode!),("@from",request.FromAccount),("@to",request.ToAccount),("@owner",owner))).Single(),ct);

    public Task<int> Apply(RailReport report, CancellationToken ct) => db.Use(async c => (await Query(c,null,
        "EXEC dbo.ApplyBankRailReport @id,@amount,@state,@fromBank,@toBank", r => r.GetInt32(0),ct,
        ("@id",report.Id),("@amount",report.Amount),("@state",report.State),
        ("@fromBank",report.FromBank),("@toBank",report.ToBank))).Single(),ct);
}
