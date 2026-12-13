using System.Data;
using Microsoft.Data.SqlClient;

sealed class SqlDatabase(string connectionString)
{
    public async Task<T> Use<T>(Func<SqlConnection, Task<T>> work, CancellationToken ct)
    {
        await using var c = new SqlConnection(connectionString);
        await c.OpenAsync(ct);
        return await work(c);
    }

    public Task<T> Write<T>(Func<SqlConnection, SqlTransaction, Task<T>> work, CancellationToken ct) =>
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
            if (value is string text) cmd.Parameters.Add(name, name=="@name" ? SqlDbType.NVarChar : SqlDbType.VarChar, Math.Max(1, text.Length)).Value = text;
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

    public static async Task<List<T>> Query<T>(SqlConnection c, SqlTransaction? t, string sql,
        Func<SqlDataReader,T> read, CancellationToken ct, params (string Name, object Value)[] parameters)
    {
        await using var cmd = Command(c,t,sql,parameters);
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        var list = new List<T>();
        while (await reader.ReadAsync(ct)) list.Add(read(reader));
        return list;
    }
}
