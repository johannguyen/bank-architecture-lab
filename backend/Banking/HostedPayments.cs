using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using static SqlDatabase;

public sealed record NewPaymentIntent(long Amount,string Currency,Guid BookingReference,string? ReturnUrl=null);
public sealed record PayerApproval(long FromAccount,string? Pin);
public sealed record HostPayout(long HostAccount);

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

    internal Task<bool> IsPaymentMerchant(string owner,CancellationToken ct) =>
        db.Use(async c=>(await Query(c,null,"EXEC dbo.IsPaymentMerchant @owner",r=>r.GetBoolean(0),ct,
            ("@owner",owner))).Single(),ct);

    internal Task<(int Status,Guid? Id,string? Error)> CreateIntent(Guid key,NewPaymentIntent request,string owner,CancellationToken ct) =>
        db.Use(async c=>(await Query(c,null,"EXEC dbo.CreatePaymentIntent @key,@amount,@currency,@booking,@owner,@returnUrl",
            r=>(r.GetInt32(0),r.IsDBNull(1)?(Guid?)null:r.GetGuid(1),r.IsDBNull(2)?null:r.GetString(2)),ct,
            ("@key",key),("@amount",request.Amount),("@currency",request.Currency),("@booking",request.BookingReference),
            ("@owner",owner),("@returnUrl",(object?)request.ReturnUrl??DBNull.Value))).Single(),ct);

    internal Task<(int Status,string? Error)> DecideIntent(Guid id,string owner,long source,bool decline,string? pin,bool allowDemoPin,CancellationToken ct) =>
        db.Use(async c=>(await Query(c,null,"EXEC dbo.DecidePaymentIntent @id,@owner,@source,@decline,@pin,@allowDemoPin",
            r=>(r.GetInt32(0),r.IsDBNull(1)?null:r.GetString(1)),ct,
            ("@id",id),("@owner",owner),("@source",source),("@decline",decline),("@pin",(object?)pin??DBNull.Value),("@allowDemoPin",allowDemoPin))).Single(),ct);

    public Task<bool> IsHostedTransfer(Guid transfer,CancellationToken ct) =>
        db.Use(async c=>(await Query(c,null,"EXEC dbo.IsHostedPaymentTransfer @transfer",r=>r.GetBoolean(0),ct,
            ("@transfer",transfer))).Single(),ct);

    internal Task<JsonElement?> ReadDisposition(Guid intent,string owner,CancellationToken ct) =>
        db.Use(async c=>(await Query(c,null,"EXEC dbo.ReadPaymentIntentDisposition @intent,@owner",
            r=>r.IsDBNull(0)?(JsonElement?)null:JsonSerializer.Deserialize<JsonElement>(r.GetString(0)),ct,
            ("@intent",intent),("@owner",owner))).Single(),ct);

    internal Task<(int Status,string? Error)> CreateDisposition(Guid intent,string owner,Guid key,string kind,long? host,CancellationToken ct) =>
        db.Use(async c=>(await Query(c,null,"EXEC dbo.CreatePaymentIntentDisposition @intent,@owner,@key,@kind,@host",
            r=>(r.GetInt32(0),r.IsDBNull(1)?null:r.GetString(1)),ct,
            ("@intent",intent),("@owner",owner),("@key",key),("@kind",kind),
            ("@host",(object?)host??DBNull.Value))).Single(),ct);
}

public sealed partial class BankController
{
    [Authorize(Policy=BankAuthentication.IntentCreate)]
    [HttpPost("payment-intents")]
    public async Task<IActionResult> CreatePaymentIntent([FromHeader(Name="Idempotency-Key")] string? key,
        [FromBody] NewPaymentIntent data,[FromServices] BankStore store,CancellationToken ct)
    {
        if (!Guid.TryParse(key,out var requestId) || requestId==Guid.Empty || data.BookingReference==Guid.Empty ||
            data.Currency!="EUR" || data.Amount is <= 0 or > 100_000_000 || data.ReturnUrl?.Length>400)
            return BadRequest(new {error="A reference UUID, idempotency UUID, integer cents and EUR are required. Return URLs cannot exceed 400 characters."});
        var owner=User.OwnerKey();
        var result=await store.CreateIntent(requestId,data,owner,ct);
        if (result.Status is 400 or 403 or 409) return StatusCode(result.Status,new {error=result.Error});
        if (result.Id is not {} id) return StatusCode(500,new {error="The bank did not create an intent."});
        var row=await store.ReadIntent(id,owner,false,ct);
        return result.Status==201 ? CreatedAtAction(nameof(PaymentIntentDetails),new {id},row) : Ok(row);
    }

    [Authorize(Policy=BankAuthentication.IntentRead)]
    [HttpGet("payment-intents/{id:guid}")]
    [ResponseCache(NoStore=true,Location=ResponseCacheLocation.None)]
    public async Task<IActionResult> PaymentIntentDetails(Guid id,[FromServices] BankStore store,CancellationToken ct)
    {
        var owner=User.OwnerKey();
        var human=owner.StartsWith("user:",StringComparison.Ordinal);
        if (!human && !await store.IsPaymentMerchant(owner,ct)) return Forbid();
        return await store.ReadIntent(id,owner,human,ct) is {} row
            ? Ok(row) : NotFound();
    }

    [Authorize(Policy=BankAuthentication.IntentAuthorize)]
    [HttpPost("payment-intents/{id:guid}/authorize")]
    public Task<IActionResult> ApprovePaymentIntent(Guid id,[FromBody] PayerApproval approval,
        [FromServices] BankStore store,[FromServices] IConfiguration config,CancellationToken ct) =>
        approval.FromAccount>0 && (approval.Pin is null || (approval.Pin.Length==4 && approval.Pin.All(char.IsAsciiDigit)))
            ? Decide(id,approval.FromAccount,false,approval.Pin,BankAuthentication.DemoPinsAllowed(config),store,ct)
            : Task.FromResult<IActionResult>(BadRequest(new {error="Choose a source account and enter a four-digit demo PIN if required."}));

    [Authorize(Policy=BankAuthentication.IntentAuthorize)]
    [HttpPost("payment-intents/{id:guid}/decline")]
    public Task<IActionResult> DeclinePaymentIntent(Guid id,[FromServices] BankStore store,CancellationToken ct) =>
        Decide(id,0,true,null,false,store,ct);

    [Authorize(Policy=BankAuthentication.IntentRead)]
    [HttpGet("payment-intents/{id:guid}/disposition")]
    [ResponseCache(NoStore=true,Location=ResponseCacheLocation.None)]
    public async Task<IActionResult> PaymentDisposition(Guid id,[FromServices] BankStore store,CancellationToken ct)
    {
        if (!await store.IsPaymentMerchant(User.OwnerKey(),ct)) return Forbid();
        return await store.ReadDisposition(id,User.OwnerKey(),ct) is {} row ? Ok(row) : NotFound();
    }

    [Authorize(Policy=BankAuthentication.IntentRefund)]
    [HttpPost("payment-intents/{id:guid}/refund")]
    public Task<IActionResult> RefundPaymentIntent(Guid id,[FromHeader(Name="Idempotency-Key")] string? key,
        [FromServices] BankStore store,CancellationToken ct) =>
        Disposition(id,key,"Refund",null,store,ct);

    [Authorize(Policy=BankAuthentication.IntentPayout)]
    [HttpPost("payment-intents/{id:guid}/payout")]
    public Task<IActionResult> PayoutPaymentIntent(Guid id,[FromHeader(Name="Idempotency-Key")] string? key,
        [FromBody] HostPayout payment,[FromServices] BankStore store,CancellationToken ct) =>
        payment.HostAccount>0 ? Disposition(id,key,"Payout",payment.HostAccount,store,ct)
            : Task.FromResult<IActionResult>(BadRequest(new {error="An eligible host account is required."}));

    private async Task<IActionResult> Decide(Guid id,long source,bool decline,string? pin,bool allowDemoPin,
        BankStore store,CancellationToken ct)
    {
        var owner=User.OwnerKey();
        var result=await store.DecideIntent(id,owner,source,decline,pin,allowDemoPin,ct);
        return result.Status switch
        {
            403 => StatusCode(403,new {error=result.Error}),
            404 => NotFound(),
            409 => Conflict(new {error=result.Error??"Payment approval could not be completed."}),
            _ => Ok(await store.ReadIntent(id,owner,true,ct))
        };
    }

    private async Task<IActionResult> Disposition(Guid id,string? key,string kind,long? host,BankStore store,CancellationToken ct)
    {
        if(!Guid.TryParse(key,out var requestId)||requestId==Guid.Empty)
            return BadRequest(new {error="Use a UUID Idempotency-Key."});
        var owner=User.OwnerKey();
        var result=await store.CreateDisposition(id,owner,requestId,kind,host,ct);
        if(result.Status==403) return StatusCode(403,new {error=result.Error});
        if(result.Status==404) return NotFound();
        if(result.Status==409) return Conflict(new {error=result.Error??"Payment disposition could not be completed."});
        var row=await store.ReadDisposition(id,owner,ct);
        return result.Status==202 ? AcceptedAtAction(nameof(PaymentDisposition),new {id},row) : Ok(row);
    }
}
