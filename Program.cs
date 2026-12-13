using Microsoft.Data.SqlClient;

var builder = WebApplication.CreateBuilder(args);
var railOnly = builder.Configuration["LabRole"] == "Rail";
var connection = builder.Configuration.GetConnectionString("Lab")
    ?? throw new InvalidOperationException("Set ConnectionStrings__Lab.");
builder.Services.AddSingleton(new SqlStore(connection));
if (!railOnly)
{
    builder.Services.AddHttpClient<RailClient>(client =>
    {
        client.BaseAddress = new Uri(builder.Configuration["RailUrl"] ?? "http://rail:8080");
        client.Timeout = TimeSpan.FromSeconds(3);
    });
    builder.Services.AddHostedService<PaymentWorker>();
}
var app = builder.Build();
app.MapGet("/health", async (SqlStore db, CancellationToken ct) =>
{
    await db.Use(async c => await SqlStore.Execute(c, null, "SELECT 1", ct), ct);
    return Results.Ok(new { status = "ok" });
});
if (railOnly)
{
    app.MapPost("/instructions/{id:guid}", async (Guid id, RailOrder request, SqlStore db, CancellationToken ct) =>
    {
        if (!TransferRequest.Valid(request.Amount, request.Mode))
            return Results.BadRequest(new { error = "Invalid rail instruction." });
        var result = await db.SendToRail(id, request, ct);
        return result is null ? Results.Conflict(new { error = "Reference payload mismatch." }) : Results.Ok(result);
    });
    app.MapGet("/instructions/{id:guid}", async (Guid id, SqlStore db, CancellationToken ct) =>
    {
        var report = await db.RailStatus(id, ct);
        return report is null ? Results.NotFound() : Results.Ok(report);
    });
    app.MapPost("/instructions/{id:guid}/return", async (Guid id, SqlStore db, CancellationToken ct) =>
    {
        var report = await db.ReturnOnRail(id, ct);
        return report is null ? Results.Conflict(new { error = "Only a settled instruction can be returned." }) : Results.Ok(report);
    });
}
else
{
    app.UseDefaultFiles();
    app.UseStaticFiles();
    app.MapGet("/api/dashboard", (SqlStore db, CancellationToken ct) => db.Dashboard(ct));
    app.MapPost("/api/transfers", async (HttpRequest http, TransferRequest request, SqlStore db, CancellationToken ct) =>
    {
        if (!Guid.TryParse(http.Headers["Idempotency-Key"].ToString(), out var key) ||
            key == Guid.Empty || !TransferRequest.Valid(request.Amount, request.Mode))
            return Results.BadRequest(new { error = "Supply a UUID idempotency key, an amount in cents, and a valid scenario." });
        var response = await db.Create(key, request, ct);
        return response.Error is null
            ? Results.Accepted($"/api/transfers/{response.Id}", new { id = response.Id, replayed = response.Replayed })
            : Results.Conflict(new { error = response.Error });
    });
    app.MapGet("/api/transfers/{id:guid}", async (Guid id, SqlStore db, CancellationToken ct) =>
    {
        var transfer = await db.Find(id, ct);
        return transfer is null ? Results.NotFound() : Results.Ok(transfer);
    });
    app.MapPost("/api/transfers/{id:guid}/return", async (Guid id, RailClient rail, SqlStore db, CancellationToken ct) =>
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
    app.MapFallbackToFile("index.html");
}
app.Run();

record TransferRequest(long Amount, string? Mode)
{
    public static bool Valid(long amount, string? mode) =>
        amount is > 0 and <= 100_000_000 && mode is "normal" or "late" or "reject";
}
record RailOrder(long Amount, string Mode);
record RailReport(Guid Id, long Amount, string State);
record CreateResult(Guid Id, bool Replayed, string? Error = null);
record Transfer(Guid Id, long Amount, string Mode, string State, bool Restored,
    DateTime CreatedAt, DateTime Deadline, string Dispatch);
