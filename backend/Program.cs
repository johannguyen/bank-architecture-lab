using Microsoft.AspNetCore.Diagnostics.HealthChecks;

var builder = WebApplication.CreateBuilder(args);
var role = builder.Configuration["LabRole"] ?? "Bank";
if (role is not ("Bank" or "Rail" or "Worker" or "MerchantControl"))
    throw new InvalidOperationException("LabRole must be Bank, Rail, Worker, or MerchantControl.");

var connection = builder.Configuration.GetConnectionString("Lab")
    ?? throw new InvalidOperationException("Set ConnectionStrings__Lab.");
builder.Services.AddSingleton(new SqlDatabase(connection));
builder.Services.AddHealthChecks().AddCheck<SqlReadiness>("sql", tags: ["ready"], timeout: TimeSpan.FromSeconds(3));
builder.Services.AddExceptionHandler<ApiErrors>();
builder.Services.AddProblemDetails(options => options.CustomizeProblemDetails = context =>
{
    context.ProblemDetails.Extensions["traceId"] = context.HttpContext.TraceIdentifier;
});
builder.Services.AddControllers()
    .ConfigureApplicationPartManager(parts =>
        parts.FeatureProviders.Add(new RoleControllerFeature(role == "Rail" ? typeof(RailController)
            : role == "Bank" ? typeof(BankController)
            : role == "MerchantControl" ? typeof(MerchantPortalController) : typeof(void))));

if (role is "Bank" or "MerchantControl") builder.Services.AddBankAuthentication(builder.Configuration);

if (role == "Rail")
{
    builder.Services.AddSingleton<RailStore>();
}
else if (role == "MerchantControl")
{
    builder.Services.AddSingleton<MerchantPortalStore>();
    builder.Services.AddHttpClient<MerchantProvisioner>(client => client.Timeout = TimeSpan.FromSeconds(5))
        .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false });
}
else
{
    builder.Services.AddSingleton<BankStore>();
    builder.Services.AddHttpClient(nameof(RailClient), client =>
    {
        client.BaseAddress = new Uri(builder.Configuration["RailUrl"] ?? "http://rail:8080");
        client.Timeout = TimeSpan.FromSeconds(3);
    });
    if (role == "Worker") builder.Services.AddHostedService<PaymentWorker>();
    else builder.Services.AddTransient(sp => new RailClient(sp.GetRequiredService<IHttpClientFactory>().CreateClient(nameof(RailClient))));
}

var app = builder.Build();
app.UseExceptionHandler();
if (role == "Bank") app.Use(async (context, next) =>
{
    context.Response.Headers["X-Bank-Engine"] = "dotnet";
    await next();
});
app.MapHealthChecks("/health/live", new HealthCheckOptions { Predicate = _ => false, ResponseWriter = WriteHealth });
app.MapHealthChecks("/health/ready", new HealthCheckOptions
{
    Predicate = check => check.Tags.Contains("ready"),
    ResponseWriter = WriteHealth
});
if (role == "MerchantControl") app.Use(async (context, next) =>
{
    context.Response.Headers.CacheControl = "no-store";
    context.Response.Headers.Pragma = "no-cache";
    await next();
});
if (role is "Bank" or "MerchantControl")
{
    app.UseAuthentication();
    app.UseAuthorization();
}
app.MapControllers();
app.Run();

static Task WriteHealth(HttpContext context, Microsoft.Extensions.Diagnostics.HealthChecks.HealthReport report) =>
    context.Response.WriteAsJsonAsync(new { status = report.Status ==
        Microsoft.Extensions.Diagnostics.HealthChecks.HealthStatus.Healthy ? "ok" : "unavailable" });
