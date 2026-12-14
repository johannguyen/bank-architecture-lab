using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Authorization;

[ApiController]
[Route("api")]
public sealed partial class BankController : ControllerBase
{
    [Authorize(Policy = BankAuthentication.Dashboard)]
    [HttpGet("dashboard")]
    public Task<object> Dashboard([FromServices] BankStore store, CancellationToken ct) => store.Dashboard(User.OwnerKey(), false, ct);

    [Authorize(Policy = BankAuthentication.SimulationAdmin)]
    [HttpGet("admin/simulation")]
    public Task<object> Simulation([FromServices] BankStore store, CancellationToken ct) => store.Dashboard(User.OwnerKey(), true, ct);

    [Authorize(Policy = BankAuthentication.AccountRead)]
    [HttpGet("accounts")]
    public async Task<IActionResult> Accounts([FromQuery] long after, [FromQuery] int limit,
        [FromServices] BankStore store, CancellationToken ct)
    {
        if (after < 0 || limit is < 0 or > 100)
            return BadRequest(new { error = "Use a nonnegative cursor and a limit of 1–100." });
        var size = limit == 0 ? 50 : limit;
        var rows = await store.ListAccounts(after, size + 1, User.OwnerKey(), ct);
        return Ok(new { accounts = rows.Take(size), nextCursor = rows.Count > size ? (long?)rows[size - 1].AccountNumber : null });
    }

    [Authorize(Policy = BankAuthentication.AccountWrite)]
    [HttpPost("accounts")]
    public async Task<IActionResult> CreateAccount([FromBody] NewAccount account, [FromServices] BankStore store,
        [FromServices] IAuthorizationService authorization, CancellationToken ct)
    {
        if (User.OwnerKey().StartsWith("user:", StringComparison.Ordinal) &&
            !(await authorization.AuthorizeAsync(User, BankAuthentication.SimulationAdmin)).Succeeded) return Forbid();
        if (string.IsNullOrWhiteSpace(account.Name) || account.Name.Trim().Length > 80 ||
            account.StartingAmount is < 0 or > 100_000_000 || !LabScenarios.IsBank(account.Bank))
            return BadRequest(new { error = "Provide a name (1–80 characters), nonnegative demo balance, and Bank A or B." });
        var created = await store.CreateAccount(account, User.OwnerKey(), ct);
        return CreatedAtAction(nameof(AccountDetails), new { number = created.AccountNumber }, created);
    }

    [Authorize(Policy = BankAuthentication.AccountRead)]
    [HttpGet("accounts/{number:long}")]
    public async Task<IActionResult> AccountDetails(long number, [FromServices] BankStore store, CancellationToken ct) =>
        await store.GetAccount(number, User.OwnerKey(), ct) is { } account ? Ok(account) : NotFound();

    [Authorize(Policy = BankAuthentication.TransferCreate)]
    [HttpPost("transfers")]
    public async Task<IActionResult> CreateTransfer([FromHeader(Name = "Idempotency-Key")] string? keyHeader,
        [FromBody] TransferRequest request, [FromServices] BankStore store,
        [FromServices] IAuthorizationService authorization, CancellationToken ct)
    {
        if (!Guid.TryParse(keyHeader, out var key) || key == Guid.Empty || !LabScenarios.IsValid(request.Amount, request.Mode) ||
            request.FromAccount <= 0 || request.ToAccount <= 0 || request.FromAccount == request.ToAccount)
            return BadRequest(new { error = "Supply a UUID idempotency key, an amount in cents, two different test accounts, and a valid scenario." });
        if ((request.Mode != "normal" || Request.Headers.ContainsKey("X-Lab-Fault")) &&
            !(await authorization.AuthorizeAsync(User, BankAuthentication.SimulationAdmin)).Succeeded) return Forbid();
        var created = await store.Create(key, request, User.OwnerKey(), ct);
        if (created.Error is not null) return Conflict(new { error = created.Error });
        if (!created.Replayed && Request.Headers["X-Lab-Fault"] == "lose-reply")
            return Problem("Simulated response loss after commit. Retry with the same idempotency key.", statusCode: 503);
        return AcceptedAtAction(nameof(TransferDetails), new { id = created.Id }, new { id = created.Id, replayed = created.Replayed });
    }

    [Authorize(Policy = BankAuthentication.TransferRead)]
    [HttpGet("transfers/{id:guid}")]
    public async Task<IActionResult> TransferDetails(Guid id, [FromServices] BankStore store, CancellationToken ct) =>
        await store.FindFor(id, User.OwnerKey(), false, ct) is { } transfer ? Ok(transfer) : NotFound();

    [Authorize(Policy = BankAuthentication.SimulationAdmin)]
    [HttpPost("transfers/{id:guid}/return")]
    public async Task<IActionResult> ReturnTransfer(Guid id, [FromServices] BankStore store,
        [FromServices] RailClient rail, CancellationToken ct)
    {
        var transfer = await store.FindFor(id, User.OwnerKey(), true, ct);
        if (transfer is null) return NotFound();
        if (await store.IsHostedTransfer(id,ct))
            return Conflict(new { error = "Use Booking's refund flow for hosted payments." });
        if (transfer.State == "Returned") return Ok(transfer);
        if (transfer.State != "Settled") return Conflict(new { error = "Only a settled transfer can be returned." });
        try
        {
            var report = await rail.RequestReturn(id, ct);
            if (report is null) return Conflict(new { error = "The rail could not return this transfer." });
            await store.Apply(report, ct);
            return Ok(await store.FindFor(id, User.OwnerKey(), true, ct));
        }
        catch (HttpRequestException)
        {
            return Problem("Rail outcome unavailable. The reconciliation worker will check for a completed return.", statusCode: 503);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return Problem("Rail request timed out. The reconciliation worker will check the transfer.", statusCode: 503);
        }
    }
}
