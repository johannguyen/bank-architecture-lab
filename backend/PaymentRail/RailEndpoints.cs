static class RailEndpoints
{
    public static void MapRailEndpoints(this WebApplication app)
    {
        app.MapPost("/instructions/{id:guid}", async (Guid id, RailOrder request, RailStore db, CancellationToken ct) =>
        {
            if (!LabScenarios.IsValid(request.Amount, request.Mode) ||
                !LabScenarios.IsBank(request.FromBank) || !LabScenarios.IsBank(request.ToBank))
                return Results.BadRequest(new { error = "Invalid rail instruction." });
            var result = await db.SendToRail(id, request, ct);
            return result is null ? Results.Conflict(new { error = "Reference payload mismatch." }) : Results.Ok(result);
        });
        app.MapGet("/instructions/{id:guid}", async (Guid id, RailStore db, CancellationToken ct) =>
        {
            var report = await db.RailStatus(id, ct);
            return report is null ? Results.NotFound() : Results.Ok(report);
        });
        app.MapPost("/instructions/{id:guid}/return", async (Guid id, RailStore db, CancellationToken ct) =>
        {
            var report = await db.ReturnOnRail(id, ct);
            return report is null ? Results.Conflict(new { error = "Only a settled instruction can be returned." }) : Results.Ok(report);
        });
    }
}
