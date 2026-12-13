var builder = WebApplication.CreateBuilder(args);
var railOnly = builder.Configuration["LabRole"] == "Rail";
var connection = builder.Configuration.GetConnectionString("Lab")
    ?? throw new InvalidOperationException("Set ConnectionStrings__Lab.");
builder.Services.AddSingleton(new SqlDatabase(connection));
if (railOnly) builder.Services.AddSingleton<RailStore>();
else
{
    builder.Services.AddSingleton<BankStore>();
    builder.Services.AddHttpClient<RailClient>(client =>
    {
        client.BaseAddress = new Uri(builder.Configuration["RailUrl"] ?? "http://rail:8080");
        client.Timeout = TimeSpan.FromSeconds(3);
    });
    builder.Services.AddHostedService<PaymentWorker>();
}
var app = builder.Build();
app.MapGet("/health/live", () => Results.Ok(new { status = "ok" }));
app.MapGet("/health/ready", async (SqlDatabase db, CancellationToken ct) =>
{
    await db.Use(async c => await SqlDatabase.Execute(c, null, "SELECT 1", ct), ct);
    return Results.Ok(new { status = "ok" });
});
if (railOnly) app.MapRailEndpoints();
else app.MapBankEndpoints();
app.Run();
