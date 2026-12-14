using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.ModelBinding;
using Microsoft.Data.SqlClient;

[ApiController]
[Authorize]
[Route("api/developer")]
[RequestSizeLimit(8192)]
public sealed class MerchantPortalController : ControllerBase
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly MerchantPortalStore store;
    private readonly MerchantProvisioner identity;
    private readonly IConfiguration config;
    private readonly ILogger<MerchantPortalController> log;

    public MerchantPortalController(MerchantPortalStore store, MerchantProvisioner identity, IConfiguration config,
        ILogger<MerchantPortalController> log)
    {
        this.store = store;
        this.identity = identity;
        this.config = config;
        this.log = log;
    }

    [HttpGet("me")]
    public IActionResult Me() => Actor() is { } actor
        ? Ok(new { developer = actor.Developer, @operator = actor.Operator, username = actor.Username })
        : Forbid();

    [HttpGet("apps")]
    public async Task<IActionResult> Apps(CancellationToken token) => Actor() is { } actor
        ? ToHttp(await store.Execute("list", actor, token))
        : Forbid();

    [HttpPost("apps")]
    public async Task<IActionResult> Submit([FromBody] MerchantApplicationRequest request, CancellationToken token)
    {
        if (Actor() is not { Developer: true } actor) return Forbid();
        var allowLoopback = config.GetValue<bool>("Auth:AllowInsecureMetadata") &&
            config.GetValue<bool>("MerchantProvisioning:AllowInsecureHttp");
        var input = MerchantInput.Parse(request, allowLoopback);
        return input is null
            ? BadRequest(new { error = "Provide a name (1–80 characters), a valid -checkout client ID, exact HTTPS return URL, and an owned bank account." })
            : ToHttp(await store.Execute("submit", actor, token, input: input));
    }

    [HttpPost("apps/{id:guid}/approve")]
    public Task<IActionResult> Approve(Guid id, [FromBody(EmptyBodyBehavior = EmptyBodyBehavior.Allow)] MerchantReviewRequest? request,
        CancellationToken token) => Review("approve", id, request, token);

    [HttpPost("apps/{id:guid}/reject")]
    public Task<IActionResult> Reject(Guid id, [FromBody(EmptyBodyBehavior = EmptyBodyBehavior.Allow)] MerchantReviewRequest? request,
        CancellationToken token) => Review("reject", id, request, token);

    [HttpPost("apps/{id:guid}/credentials")]
    public async Task<IActionResult> Credentials(Guid id, [FromBody] MerchantCredentialRequest request, CancellationToken token)
    {
        if (Actor() is not { Developer: true } actor) return Forbid();
        if (request.Action is not ("issue" or "rotate" or "revoke"))
            return BadRequest(new { error = "Choose issue, rotate, or revoke." });
        var result = await store.Execute("credentials-begin", actor, token, id, credentialAction: request.Action);
        if (!result.Ok) return ToHttp(result);
        var lease = JsonSerializer.Deserialize<MerchantLease>(result.Body, Json)
            ?? throw new InvalidOperationException("The merchant credential operation could not start.");

        // The maximum duration is shorter than the DB lease. A stopped replica cannot
        // come back later and overwrite a credential operation owned by another request.
        using var scope = CancellationTokenSource.CreateLinkedTokenSource(token);
        scope.CancelAfter(TimeSpan.FromSeconds(30));
        try
        {
            var apiUrl = request.Action != "revoke" ? identity.PublicApiUrl : null;
            var tokenEndpoint = request.Action != "revoke" ? identity.PublicTokenEndpoint : null;
            var admin = await identity.AdminToken(scope.Token);
            var clientId = await identity.Prepare(admin, lease, request.Action != "revoke", scope.Token);
            string? secret = null;
            if (request.Action == "revoke")
            {
                if (clientId.HasValue)
                    await identity.Revoke(admin, clientId.Value, lease, scope.Token);
            }
            else
            {
                if (clientId is null) throw new InvalidOperationException("Missing enrolled Keycloak client.");
                var registered = await store.Execute("register", actor, scope.Token, id, lease: lease.Lease);
                if (!registered.Ok)
                {
                    await MarkFailed(actor, lease);
                    return ToHttp(registered);
                }
                secret = await identity.Issue(admin, clientId.Value, lease, scope.Token);
            }

            // Do not display a secret before the authoritative SQL state records the operation.
            var completed = await store.Execute("credentials-finish", actor, scope.Token, id, lease: lease.Lease, success: true);
            if (!completed.Ok) return ToHttp(completed);
            if (request.Action == "revoke") return Ok(new { credentialStatus = "Revoked" });
            return Ok(new
            {
                clientId = lease.ClientId,
                clientSecret = secret,
                apiUrl,
                tokenEndpoint,
                returnUrl = lease.ReturnUrl,
                roles = MerchantProvisioner.Roles,
            });
        }
        catch (MerchantIdentityConflict ex)
        {
            await MarkFailed(actor, lease);
            log.LogWarning("Merchant credential ownership check failed.");
            return Conflict(new { error = ex.Message });
        }
        catch (SqlException ex) when (ex.Number is >= 51020 and <= 51027)
        {
            await MarkFailed(actor, lease);
            log.LogWarning("Merchant ledger registration rejected with code {Code}.", ex.Number);
            return Conflict(new { error = ex.Number == 51022 ? ex.Message : "This approved client, receiving account, or return URI cannot be registered." });
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or SqlException or InvalidOperationException or OperationCanceledException)
        {
            await MarkFailed(actor, lease);
            log.LogWarning("Merchant credential operation unavailable ({Failure}).", ex.GetType().Name);
            return StatusCode(503, new { error = "Credential provisioning is unavailable. No past secret can be recovered; explicitly rotate or revoke to recover." });
        }
    }

    private async Task MarkFailed(MerchantActor actor, MerchantLease lease)
    {
        try
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
            await store.Execute("credentials-finish", actor, timeout.Token, lease.Id, lease: lease.Lease, success: false);
        }
        catch (Exception ex) when (ex is SqlException or OperationCanceledException or InvalidOperationException)
        {
            log.LogWarning("Merchant credential lease will expire automatically ({Failure}).", ex.GetType().Name);
        }
    }

    private async Task<IActionResult> Review(string action, Guid id, MerchantReviewRequest? request, CancellationToken token)
    {
        if (Actor() is not { Operator: true } actor) return Forbid();
        var reason = request?.Reason?.Trim();
        if (reason is { Length: > 200 } || (reason?.Any(char.IsControl) ?? false))
            return BadRequest(new { error = "Use an optional review reason of no more than 200 characters." });
        return ToHttp(await store.Execute(action, actor, token, id, reason: string.IsNullOrEmpty(reason) ? null : reason));
    }

    private MerchantActor? Actor()
    {
        var owner = User.OwnerKey();
        if (!owner.StartsWith("user:", StringComparison.Ordinal)) return null;
        var resource = config["Auth:Audience"] ?? "bank-api";
        var developer = User.HasResourceRole(resource, "developer");
        var op = User.HasResourceRole(resource, "merchant-operator");
        if (!developer && !op) return null;
        var name = User.FindFirst("preferred_username")?.Value;
        return new(owner, name is { Length: >= 1 and <= 128 } && !name.Any(char.IsControl) ? name : owner[5..], developer, op);
    }

    private static ContentResult ToHttp(MerchantReply reply) =>
        new() { Content = reply.Body, ContentType = "application/json; charset=utf-8", StatusCode = reply.Status };
}
