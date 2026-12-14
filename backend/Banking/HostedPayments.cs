using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using static SqlDatabase;

public sealed record NewPaymentIntent(long Amount,string Currency,Guid BookingReference);
public sealed record PayerApproval(long FromAccount);

public sealed partial class BankStore
{
    internal Task<JsonElement?> ReadIntent(Guid id,string owner,bool human,CancellationToken ct) =>
        db.Use(async c =>
        {
            var rows=await Query(c,null,"EXEC dbo.ReadPaymentIntent @id,@owner,@human",
                r=>r.IsDBNull(0) ? (JsonElement?)null : JsonSerializer.Deserialize<JsonElement>(r.GetString(0)), ct,
                ("@id",id),("@owner",owner),("@human",human));
            return rows.SingleOrDefault();
        },ct);

    internal Task<(int Status,Guid Id)> CreateIntent(Guid key,NewPaymentIntent request,string owner,CancellationToken ct) =>
        db.Use(async c=>(await Query(c,null,"EXEC dbo.CreatePaymentIntent @key,@amount,@currency,@booking,@owner",
            r=>(r.GetInt32(0),r.GetGuid(1)),ct,
            ("@key",key),("@amount",request.Amount),("@currency",request.Currency),("@booking",request.BookingReference),("@owner",owner))).Single(),ct);

    internal Task<(int Status,string? Error)> DecideIntent(Guid id,string owner,long source,bool decline,CancellationToken ct) =>
        db.Use(async c=>(await Query(c,null,"EXEC dbo.DecidePaymentIntent @id,@owner,@source,@decline",
            r=>(r.GetInt32(0),r.IsDBNull(1)?null:r.GetString(1)),ct,
            ("@id",id),("@owner",owner),("@source",source),("@decline",decline))).Single(),ct);
}

public sealed partial class BankController
{
    [Authorize(Policy=BankAuthentication.IntentCreate)]
    [HttpPost("payment-intents")]
    public async Task<IActionResult> CreatePaymentIntent([FromHeader(Name="Idempotency-Key")] string? key,
        [FromBody] NewPaymentIntent data,[FromServices] BankStore store,CancellationToken ct)
    {
        if (!Guid.TryParse(key,out var requestId) || requestId==Guid.Empty || data.BookingReference==Guid.Empty ||
            data.Currency!="EUR" || data.Amount is <= 0 or > 100_000_000)
            return BadRequest(new {error="A booking UUID, idempotency UUID, integer cents and EUR are required."});
        var owner=User.OwnerKey();
        var result=await store.CreateIntent(requestId,data,owner,ct);
        if (result.Status==409) return Conflict(new {error="This key is bound to another payment request."});
        var row=await store.ReadIntent(result.Id,owner,false,ct);
        return result.Status==201 ? CreatedAtAction(nameof(PaymentIntentDetails),new {id=result.Id},row) : Ok(row);
    }

    [Authorize(Policy=BankAuthentication.IntentRead)]
    [HttpGet("payment-intents/{id:guid}")]
    [ResponseCache(NoStore=true,Location=ResponseCacheLocation.None)]
    public async Task<IActionResult> PaymentIntentDetails(Guid id,[FromServices] BankStore store,CancellationToken ct)
    {
        var owner=User.OwnerKey();
        return await store.ReadIntent(id,owner,owner.StartsWith("user:",StringComparison.Ordinal),ct) is {} row
            ? Ok(row) : NotFound();
    }

    [Authorize(Policy=BankAuthentication.IntentAuthorize)]
    [HttpPost("payment-intents/{id:guid}/authorize")]
    public Task<IActionResult> ApprovePaymentIntent(Guid id,[FromBody] PayerApproval approval,
        [FromServices] BankStore store,CancellationToken ct) =>
        approval.FromAccount>0 ? Decide(id,approval.FromAccount,false,store,ct)
            : Task.FromResult<IActionResult>(BadRequest(new {error="Choose a source account."}));

    [Authorize(Policy=BankAuthentication.IntentAuthorize)]
    [HttpPost("payment-intents/{id:guid}/decline")]
    public Task<IActionResult> DeclinePaymentIntent(Guid id,[FromServices] BankStore store,CancellationToken ct) =>
        Decide(id,0,true,store,ct);

    private async Task<IActionResult> Decide(Guid id,long source,bool decline,BankStore store,CancellationToken ct)
    {
        var owner=User.OwnerKey();
        var result=await store.DecideIntent(id,owner,source,decline,ct);
        if (result.Status==404) return NotFound();
        if (result.Status==409) return Conflict(new {error=result.Error??"Payment approval could not be completed."});
        return Ok(await store.ReadIntent(id,owner,true,ct));
    }
}
