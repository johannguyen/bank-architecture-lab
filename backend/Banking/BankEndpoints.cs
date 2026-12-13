static class BankEndpoints
{
    public static void MapBankEndpoints(this WebApplication app)
    {
        app.MapGet("/api/dashboard", (BankStore db, CancellationToken ct) => db.Dashboard(ct));
        app.MapPost("/api/accounts", async (NewAccount account, BankStore db, CancellationToken ct) =>
        {
            if (string.IsNullOrWhiteSpace(account.Name) || account.Name.Trim().Length > 80 ||
                account.StartingAmount is < 0 or > 100_000_000 || account.Bank is not ("A" or "B"))
                return Results.BadRequest(new { error = "Provide a name (1–80 characters), nonnegative demo balance, and Bank A or B." });
            var created = await db.CreateAccount(account,ct);
            return Results.Created($"/api/accounts/{created.AccountNumber}",created);
        });
        app.MapGet("/api/accounts/{number:long}", async (long number, BankStore db, CancellationToken ct) =>
        {
            var account = await db.GetAccount(number,ct);
            return account is null ? Results.NotFound() : Results.Ok(account);
        });
        app.MapPost("/api/transfers", async (HttpRequest http, TransferRequest request, BankStore db, CancellationToken ct) =>
        {
            if (!Guid.TryParse(http.Headers["Idempotency-Key"].ToString(), out var key) ||
                key == Guid.Empty || !LabScenarios.IsValid(request.Amount, request.Mode) ||
                request.FromAccount<=0 || request.ToAccount<=0 || request.FromAccount==request.ToAccount)
                return Results.BadRequest(new { error = "Supply a UUID idempotency key, an amount in cents, two different test accounts, and a valid scenario." });
            var response = await db.Create(key, request, ct);
            // Simulate a response lost after the durable commit, not a second transaction.
            if (response.Error is null && !response.Replayed && http.Headers["X-Lab-Fault"]=="lose-reply")
                return Results.Problem("Simulated response loss after commit. Retry with the same idempotency key.",statusCode:503);
            return response.Error is null
                ? Results.Accepted($"/api/transfers/{response.Id}", new { id = response.Id, replayed = response.Replayed })
                : Results.Conflict(new { error = response.Error });
        });
        app.MapGet("/api/transfers/{id:guid}", async (Guid id, BankStore db, CancellationToken ct) =>
        {
            var transfer = await db.Find(id, ct);
            return transfer is null ? Results.NotFound() : Results.Ok(transfer);
        });
        app.MapPost("/api/transfers/{id:guid}/return", async (Guid id, RailClient rail, BankStore db, CancellationToken ct) =>
        {
            var transfer = await db.Find(id, ct);
            if (transfer is null) return Results.NotFound();
            if (transfer.State is "Returned") return Results.Ok(transfer);
            if (transfer.State is not "Settled")
                return Results.Conflict(new { error = "Only a settled transfer can be returned." });
            try
            {
                var report = await rail.RequestReturn(id, ct);
                if (report is null) return Results.Conflict(new { error = "The rail could not return this transfer." });
                await db.Apply(report, ct);
                return Results.Ok(await db.Find(id, ct));
            }
            catch (HttpRequestException)
            {
                return Results.Problem("Rail outcome unavailable. The reconciliation worker will check for a completed return.", statusCode: 503);
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                return Results.Problem("Rail request timed out. The reconciliation worker will check the transfer.", statusCode: 503);
            }
        });
    }
}
