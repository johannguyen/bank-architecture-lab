using Microsoft.AspNetCore.Mvc;

[ApiController]
[Route("api")]
public sealed class BankController : ControllerBase
{
    [HttpGet("dashboard")]
    public Task<object> Dashboard([FromServices] BankStore store, CancellationToken ct) => store.Dashboard(ct);

    [HttpGet("accounts")]
    public async Task<IActionResult> Accounts([FromQuery] long after, [FromQuery] int limit,
        [FromServices] BankStore store, CancellationToken ct)
    {
        if (after < 0 || limit is < 0 or > 100)
            return BadRequest(new { error = "Use a nonnegative cursor and a limit of 1–100." });
        var size = limit == 0 ? 50 : limit;
        var rows = await store.ListAccounts(after, size + 1, ct);
        return Ok(new { accounts = rows.Take(size), nextCursor = rows.Count > size ? (long?)rows[size - 1].AccountNumber : null });
    }

    [HttpPost("accounts")]
    public async Task<IActionResult> CreateAccount([FromBody] NewAccount account, [FromServices] BankStore store,
        CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(account.Name) || account.Name.Trim().Length > 80 ||
            account.StartingAmount is < 0 or > 100_000_000 || !LabScenarios.IsBank(account.Bank))
            return BadRequest(new { error = "Provide a name (1–80 characters), nonnegative demo balance, and Bank A or B." });
        var created = await store.CreateAccount(account, ct);
        return CreatedAtAction(nameof(AccountDetails), new { number = created.AccountNumber }, created);
    }

    [HttpGet("accounts/{number:long}")]
    public async Task<IActionResult> AccountDetails(long number, [FromServices] BankStore store, CancellationToken ct) =>
        await store.GetAccount(number, ct) is { } account ? Ok(account) : NotFound();

    [HttpPost("transfers")]
    public async Task<IActionResult> CreateTransfer([FromHeader(Name = "Idempotency-Key")] string? keyHeader,
        [FromBody] TransferRequest request, [FromServices] BankStore store, CancellationToken ct)
    {
        if (!Guid.TryParse(keyHeader, out var key) || key == Guid.Empty || !LabScenarios.IsValid(request.Amount, request.Mode) ||
            request.FromAccount <= 0 || request.ToAccount <= 0 || request.FromAccount == request.ToAccount)
            return BadRequest(new { error = "Supply a UUID idempotency key, an amount in cents, two different test accounts, and a valid scenario." });
        var created = await store.Create(key, request, ct);
        if (created.Error is not null) return Conflict(new { error = created.Error });
        if (!created.Replayed && Request.Headers["X-Lab-Fault"] == "lose-reply")
            return Problem("Simulated response loss after commit. Retry with the same idempotency key.", statusCode: 503);
        return AcceptedAtAction(nameof(TransferDetails), new { id = created.Id }, new { id = created.Id, replayed = created.Replayed });
    }

    [HttpGet("transfers/{id:guid}")]
    public async Task<IActionResult> TransferDetails(Guid id, [FromServices] BankStore store, CancellationToken ct) =>
        await store.Find(id, ct) is { } transfer ? Ok(transfer) : NotFound();

    [HttpPost("transfers/{id:guid}/return")]
    public async Task<IActionResult> ReturnTransfer(Guid id, [FromServices] BankStore store,
        [FromServices] RailClient rail, CancellationToken ct)
    {
        var transfer = await store.Find(id, ct);
        if (transfer is null) return NotFound();
        if (transfer.State == "Returned") return Ok(transfer);
        if (transfer.State != "Settled") return Conflict(new { error = "Only a settled transfer can be returned." });
        try
        {
            var report = await rail.RequestReturn(id, ct);
            if (report is null) return Conflict(new { error = "The rail could not return this transfer." });
            await store.Apply(report, ct);
            return Ok(await store.Find(id, ct));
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
