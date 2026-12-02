using System.Net;
using System.Net.Http.Headers;
using System.Net.Mail;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;

namespace AloBall.Web.Security;

public sealed record EmailSendResult(bool SentViaExternalProvider, string ProviderUsed, string? DevPreviewNote = null);

public interface ISecurityEmailSender
{
    Task<EmailSendResult> SendEmailAsync(string toEmail, string subject, string htmlBody, string plainTextBody, CancellationToken ct = default);
}

/// <summary>
/// Pluggable transactional security email sender for Email Verification & Password Reset (Task #8).
/// Supports Resend HTTP API, SMTP, and safe LogFallback in Development/Staging when no credentials are configured.
/// </summary>
public sealed class SecurityEmailSender : ISecurityEmailSender
{
    private readonly EmailDeliveryOptions _options;
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly ILogger<SecurityEmailSender> _logger;
    private readonly IHostEnvironment _env;

    public SecurityEmailSender(
        IOptions<EmailDeliveryOptions> options,
        IHttpClientFactory httpClientFactory,
        ILogger<SecurityEmailSender> logger,
        IHostEnvironment env)
    {
        _options = options.Value;
        _httpClientFactory = httpClientFactory;
        _logger = logger;
        _env = env;
    }

    public async Task<EmailSendResult> SendEmailAsync(
        string toEmail,
        string subject,
        string htmlBody,
        string plainTextBody,
        CancellationToken ct = default)
    {
        var resendKey = !string.IsNullOrWhiteSpace(_options.ResendApiKey)
            ? _options.ResendApiKey
            : Environment.GetEnvironmentVariable("RESEND_API_KEY");

        if (string.Equals(_options.Provider, "Resend", StringComparison.OrdinalIgnoreCase) && !string.IsNullOrWhiteSpace(resendKey))
        {
            var client = _httpClientFactory.CreateClient();
            client.Timeout = TimeSpan.FromSeconds(10);

            using var req = new HttpRequestMessage(HttpMethod.Post, "https://api.resend.com/emails");
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", resendKey);
            var payload = new
            {
                from = $"{_options.FromName} <{_options.FromAddress}>",
                to = new[] { toEmail },
                subject,
                html = htmlBody,
                text = plainTextBody
            };
            req.Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");
            using var res = await client.SendAsync(req, ct);
            if (res.IsSuccessStatusCode)
            {
                return new EmailSendResult(true, "Resend");
            }
            _logger.LogWarning("Resend email delivery failed with status {StatusCode}; falling back to secure log.", (int)res.StatusCode);
        }

        var smtpHost = !string.IsNullOrWhiteSpace(_options.SmtpHost)
            ? _options.SmtpHost
            : Environment.GetEnvironmentVariable("SMTP_HOST");

        if (string.Equals(_options.Provider, "Smtp", StringComparison.OrdinalIgnoreCase) && !string.IsNullOrWhiteSpace(smtpHost))
        {
            var smtpUser = _options.SmtpUser ?? Environment.GetEnvironmentVariable("SMTP_USER");
            var smtpPass = _options.SmtpPassword ?? Environment.GetEnvironmentVariable("SMTP_PASSWORD");

            using var msg = new MailMessage
            {
                From = new MailAddress(_options.FromAddress, _options.FromName),
                Subject = subject,
                Body = htmlBody,
                IsBodyHtml = true
            };
            msg.To.Add(toEmail);

            using var smtp = new SmtpClient(smtpHost, _options.SmtpPort)
            {
                EnableSsl = _options.SmtpEnableSsl,
                Credentials = !string.IsNullOrWhiteSpace(smtpUser)
                    ? new NetworkCredential(smtpUser, smtpPass)
                    : CredentialCache.DefaultNetworkCredentials
            };
            await smtp.SendMailAsync(msg, ct);
            return new EmailSendResult(true, "Smtp");
        }

        // Safe LogFallback when external SMTP/Resend keys are not yet configured
        _logger.LogInformation(
            "[SECURITY_EMAIL_FALLBACK] To={To} Subject={Subject} (Configure AloBall:Email or RESEND_API_KEY/SMTP_HOST for live delivery)",
            InputSecurityHelper.SanitizeLogValue(toEmail, 128),
            InputSecurityHelper.SanitizeLogValue(subject, 160));

        string? devNote = _env.IsDevelopment() ? plainTextBody : null;
        return new EmailSendResult(false, "LogFallback", devNote);
    }
}
