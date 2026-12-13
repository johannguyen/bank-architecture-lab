using System.Net;
using System.Net.Http.Json;

sealed class RailClient(HttpClient http)
{
    public Task<RailReport?> Status(Guid id, CancellationToken ct) =>
        Call(HttpMethod.Get,$"/instructions/{id}",null,ct);

    public Task<RailReport?> Send(Transfer p, CancellationToken ct) =>
        Call(HttpMethod.Post,$"/instructions/{p.Id}",new RailOrder(p.Amount,p.Mode),ct);

    public Task<RailReport?> RequestReturn(Guid id, CancellationToken ct) =>
        Call(HttpMethod.Post,$"/instructions/{id}/return",null,ct);

    private async Task<RailReport?> Call(HttpMethod method, string url, object? body, CancellationToken ct)
    {
        using var request = new HttpRequestMessage(method,url);
        if (body is not null) request.Content = JsonContent.Create(body);
        using var response = await http.SendAsync(request,ct);
        if (response.StatusCode==HttpStatusCode.NotFound) return null;
        if (response.StatusCode==HttpStatusCode.Conflict && url.EndsWith("/return",StringComparison.Ordinal)) return null;
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadFromJsonAsync<RailReport>(cancellationToken:ct);
    }
}

sealed class PaymentWorker(SqlStore db, RailClient rail, ILogger<PaymentWorker> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(500));
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                await db.RestoreExpired(stoppingToken);
                foreach(var p in await db.Pending(stoppingToken))
                {
                    try
                    {
                        var report = await rail.Status(p.Id,stoppingToken);
                        // The lab rail guarantees deduplication by reference; a real provider contract must be checked.
                        if (report is null && p.State=="Pending" && await db.Claim(p.Id,stoppingToken))
                            report = await rail.Send(p,stoppingToken);
                        if (report is not null && report.State!="Pending" && report.State!=p.State)
                            await db.Apply(report,stoppingToken);
                    }
                    catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
                    {
                        log.LogWarning(ex,"Could not reconcile transfer {TransferId}; will check again.",p.Id);
                    }
                }
            }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                log.LogWarning(ex,"Payment worker tick failed.");
            }
        }
    }
}
