using System.Data;
using Microsoft.Data.SqlClient;

internal sealed record MerchantActor(string Owner, string Username, bool Developer, bool Operator);
internal sealed record MerchantApplicationInput(string Name, string ClientId, string ReturnUrl, long ReceivingAccount, bool DevLoopback);
internal sealed record MerchantReply(int Status, string Body)
{
    internal bool Ok => Status is >= 200 and < 300;
}
internal sealed record MerchantLease(Guid Id, Guid Lease, string ClientId, string ReturnUrl);

public sealed class MerchantPortalStore(SqlDatabase sql)
{
    internal Task<MerchantReply> Execute(string action, MerchantActor actor, CancellationToken token,
        Guid? id = null, MerchantApplicationInput? input = null, string? reason = null,
        string? credentialAction = null, Guid? lease = null, bool success = false) =>
        sql.Use(async connection =>
        {
            await using var command = connection.CreateCommand();
            command.CommandText = "dbo.MerchantPortalCommand";
            command.CommandType = CommandType.StoredProcedure;
            command.CommandTimeout = 8;
            command.Parameters.Add("@action", SqlDbType.VarChar, 24).Value = action;
            command.Parameters.Add("@actor", SqlDbType.VarChar, 200).Value = actor.Owner;
            command.Parameters.Add("@username", SqlDbType.NVarChar, 128).Value = actor.Username;
            command.Parameters.Add("@developer", SqlDbType.Bit).Value = actor.Developer;
            command.Parameters.Add("@operator", SqlDbType.Bit).Value = actor.Operator;
            command.Parameters.Add("@id", SqlDbType.UniqueIdentifier).Value = Db(id);
            command.Parameters.Add("@name", SqlDbType.NVarChar, 80).Value = Db(input?.Name);
            command.Parameters.Add("@clientId", SqlDbType.VarChar, 63).Value = Db(input?.ClientId);
            command.Parameters.Add("@returnUrl", SqlDbType.NVarChar, 400).Value = Db(input?.ReturnUrl);
            command.Parameters.Add("@receivingAccount", SqlDbType.BigInt).Value = Db(input?.ReceivingAccount);
            command.Parameters.Add("@reason", SqlDbType.NVarChar, 200).Value = Db(reason);
            command.Parameters.Add("@credentialAction", SqlDbType.VarChar, 6).Value = Db(credentialAction);
            command.Parameters.Add("@lease", SqlDbType.UniqueIdentifier).Value = Db(lease);
            command.Parameters.Add("@success", SqlDbType.Bit).Value = success;
            command.Parameters.Add("@devLoopback", SqlDbType.Bit).Value = input?.DevLoopback ?? false;
            await using var reader = await command.ExecuteReaderAsync(CommandBehavior.SingleRow, token);
            return await reader.ReadAsync(token)
                ? new MerchantReply(reader.GetInt32(0), reader.GetString(1))
                : throw new InvalidOperationException("No portal result.");
        }, token);

    private static object Db<T>(T value) => (object?)value ?? DBNull.Value;
}
