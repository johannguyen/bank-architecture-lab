using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;

public sealed class MerchantProvisioner(HttpClient client, IConfiguration config)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    internal static readonly string[] Roles = ["intents:create", "intents:read", "intents:refund"];
    private const string Marker = "bank.portal.application-id";

    internal string PublicApiUrl => Endpoint(config["MerchantProvisioning:PublicApiUrl"] ?? "http://localhost:8081", false).AbsoluteUri.TrimEnd('/');
    internal string PublicTokenEndpoint => Endpoint(
        config["MerchantProvisioning:PublicTokenEndpoint"] ??
        "http://localhost:8191/realms/banking-lab/protocol/openid-connect/token", false).AbsoluteUri;

    private string Realm => config["MerchantProvisioning:Realm"] is null or "banking-lab"
        ? "banking-lab" : throw new InvalidOperationException("Merchant provisioning requires the Bank realm.");

    private Uri Authority => Endpoint(config["MerchantProvisioning:Authority"] ?? "http://keycloak:8080", true);

    private bool InsecureDev => config.GetValue<bool>("Auth:AllowInsecureMetadata") &&
        config.GetValue<bool>("MerchantProvisioning:AllowInsecureHttp");

    private Uri Endpoint(string value, bool internalEndpoint)
    {
        if (Uri.TryCreate(value, UriKind.Absolute, out var uri) && uri.Port > 0 && string.IsNullOrEmpty(uri.UserInfo)
            && string.IsNullOrEmpty(uri.Query) && string.IsNullOrEmpty(uri.Fragment) &&
            (uri.Scheme == "https" || (InsecureDev && uri.Scheme == "http" &&
                (uri.IsLoopback || (internalEndpoint && uri.Host == "keycloak")))))
            return uri;
        throw new InvalidOperationException("Invalid merchant provisioning URL; HTTPS is required outside local development.");
    }

    private Uri EndpointPath(string path) => new(Authority.AbsoluteUri.TrimEnd('/') + "/" + path);

    internal async Task<string> AdminToken(CancellationToken token)
    {
        var id = config["MerchantProvisioning:ClientId"] ?? "merchant-provisioner";
        var secret = config["MerchantProvisioning:ClientSecret"];
        if (id != "merchant-provisioner" || string.IsNullOrWhiteSpace(secret))
            throw new InvalidOperationException("Merchant provisioning identity is not configured.");
        using var form = new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["grant_type"] = "client_credentials",
            ["client_id"] = id,
            ["client_secret"] = secret,
        });
        using var response = await client.PostAsync(EndpointPath($"realms/{Realm}/protocol/openid-connect/token"), form, token);
        response.EnsureSuccessStatusCode();
        var result = await response.Content.ReadFromJsonAsync<TokenReply>(Json, token);
        return result?.AccessToken is { Length: > 0 } value ? value :
            throw new HttpRequestException("Missing provisioning token.");
    }

    internal async Task<Guid?> Prepare(string admin, MerchantLease lease, bool create, CancellationToken token)
    {
        var path = "clients?clientId=" + Uri.EscapeDataString(lease.ClientId);
        using var listing = await Send(admin, HttpMethod.Get, path, null, token);
        var found = await listing.Content.ReadFromJsonAsync<ClientReply[]>(Json, token) ?? [];
        var match = found.SingleOrDefault(item => item.ClientId == lease.ClientId);
        if (match is null && create)
        {
            using var created = await Send(admin, HttpMethod.Post, "clients", Representation(lease, false), token);
            // Do not infer the UUID or ownership from the Location header.
            using var probe = await Send(admin, HttpMethod.Get, path, null, token);
            match = (await probe.Content.ReadFromJsonAsync<ClientReply[]>(Json, token) ?? [])
                .SingleOrDefault(item => item.ClientId == lease.ClientId);
        }
        if (match is null)
        {
            if (!create) return null;
            throw new HttpRequestException("The enrolled merchant client is not available.");
        }
        if (match.Id == Guid.Empty) throw new MerchantIdentityConflict("The enrolled identity was missing its Bank client identifier.");
        using var detail = await Send(admin, HttpMethod.Get, $"clients/{match.Id:D}", null, token);
        var registered = await detail.Content.ReadFromJsonAsync<ClientReply>(Json, token);
        if (registered is null || registered.Id != match.Id || registered.ClientId != lease.ClientId || registered.Attributes is null ||
            !registered.Attributes.TryGetValue(Marker, out var owner) || owner != lease.Id.ToString("D"))
            throw new MerchantIdentityConflict("The client ID is already registered outside this application.");
        return match.Id;
    }

    internal async Task<string> Issue(string admin, Guid clientId, MerchantLease lease, CancellationToken token)
    {
        var path = $"clients/{clientId:D}";
        // Keep the account disabled until the scoped representation and a fresh secret are in place.
        using (await Send(admin, HttpMethod.Put, path, Representation(lease, false), token)) { }
        using var response = await Send(admin, HttpMethod.Post, path + "/client-secret", null, token);
        var result = await response.Content.ReadFromJsonAsync<SecretReply>(Json, token);
        if (result?.Value is not { Length: > 0 } secret)
            throw new HttpRequestException("Keycloak did not issue a credential.");
        using (await Send(admin, HttpMethod.Delete, path + "/client-secret/rotated", null, token, allowNotFound: true)) { }
        using (await Send(admin, HttpMethod.Put, path, Representation(lease, true), token)) { }
        return secret;
    }

    internal async Task Revoke(string admin, Guid clientId, MerchantLease lease, CancellationToken token)
    {
        using (await Send(admin, HttpMethod.Put, $"clients/{clientId:D}", Representation(lease, false), token)) { }
    }

    private static object Representation(MerchantLease lease, bool enabled) => new
    {
        clientId = lease.ClientId,
        enabled,
        protocol = "openid-connect",
        publicClient = false,
        clientAuthenticatorType = "client-secret",
        serviceAccountsEnabled = true,
        standardFlowEnabled = false,
        implicitFlowEnabled = false,
        directAccessGrantsEnabled = false,
        fullScopeAllowed = false,
        defaultClientScopes = new[] { "basic", "profile", "roles", "bank-merchant-checkout" },
        optionalClientScopes = Array.Empty<string>(),
        redirectUris = Array.Empty<string>(), // Client-credentials flow has no OAuth redirect.
        webOrigins = Array.Empty<string>(),
        attributes = new Dictionary<string, string>
        {
            [Marker] = lease.Id.ToString("D"),
            ["use.refresh.tokens"] = "false",
            ["client_credentials.use_refresh_token"] = "false",
        },
    };

    private async Task<HttpResponseMessage> Send(string admin, HttpMethod method, string path, object? body,
        CancellationToken token, bool allowNotFound = false)
    {
        using var request = new HttpRequestMessage(method, EndpointPath($"admin/realms/{Realm}/{path}"));
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", admin);
        if (body is not null) request.Content = JsonContent.Create(body, options: Json);
        var response = await client.SendAsync(request, token);
        if (response.IsSuccessStatusCode || (allowNotFound && response.StatusCode == HttpStatusCode.NotFound)) return response;
        var status = response.StatusCode;
        response.Dispose();
        throw new HttpRequestException("Keycloak provisioning operation failed.", null, status);
    }

    private sealed record ClientReply(Guid Id, string ClientId, Dictionary<string, string>? Attributes);
    private sealed record SecretReply(string? Value);
    private sealed record TokenReply([property: System.Text.Json.Serialization.JsonPropertyName("access_token")] string? AccessToken);
}

internal sealed class MerchantIdentityConflict(string message) : Exception(message);
