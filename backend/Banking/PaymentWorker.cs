sealed class PaymentWorker(BankStore db, RailClient rail, ILogger<PaymentWorker> log) : BackgroundService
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
