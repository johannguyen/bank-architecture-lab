using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;

internal static partial class MerchantInput
{
    [GeneratedRegex(@"\A[a-z][a-z0-9-]*-checkout\z", RegexOptions.CultureInvariant)]
    private static partial Regex ClientId();

    [GeneratedRegex(@"\A(?:https|http)://[A-Za-z0-9.-]+(?::[0-9]{1,5})?/[a-zA-Z0-9._:/&=~+%$!(),;*-]*\z", RegexOptions.CultureInvariant)]
    private static partial Regex CallbackSyntax();

    internal static MerchantApplicationInput? Parse(MerchantApplicationRequest request, bool allowLoopback)
    {
        var name = request.Name?.Trim();
        if (name is not { Length: >= 1 and <= 80 } || name.Any(char.IsControl) ||
            request.ClientId is not { Length: >= 10 and <= 63 } clientId || !ClientId().IsMatch(clientId) ||
            request.ReturnUrl is not { Length: > 0 and <= 400 } callback || !CallbackSyntax().IsMatch(callback) ||
            !Uri.TryCreate(callback, UriKind.Absolute, out var address) || address.Port <= 0 ||
            !string.IsNullOrEmpty(address.UserInfo) || !string.IsNullOrEmpty(address.Query) || !string.IsNullOrEmpty(address.Fragment) ||
            (address.Scheme != "https" && !(allowLoopback && address.Scheme == "http" && address.Host is "localhost" or "127.0.0.1" &&
               !address.IsDefaultPort)))
            return null;

        var number = request.ReceivingAccount.ValueKind switch
        {
            JsonValueKind.String => request.ReceivingAccount.GetString(),
            JsonValueKind.Number => request.ReceivingAccount.GetRawText(),
            _ => null,
        };
        if (number is null || !long.TryParse(number, NumberStyles.None, CultureInfo.InvariantCulture, out var account) || account <= 0)
            return null;

        // Keep the approved exact URI (case, trailing slash and escaping matter).
        return new(name, clientId, callback, account, address.Scheme == "http");
    }
}

public sealed record MerchantApplicationRequest(string? Name, string? ClientId, string? ReturnUrl, JsonElement ReceivingAccount);
public sealed record MerchantReviewRequest(string? Reason);
public sealed record MerchantCredentialRequest(string? Action);
