using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using AloBall.Web.Data;
using AloBall.Web.Data.Entities;
using AloBall.Web.Security;
using AloBall.Web.Services;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace AloBall.Tests;

/// <summary>
/// End-to-end security & functional verification for AloBall Command Studio:
/// 4-tier RBAC, last-SuperAdmin guard, one-time SuperAdmin promote, No-Code Settings
/// (Maintenance 503, Live Banner, Legal Entity override), Dynamic Banned Keywords,
/// 24h Report Takedown, QuickSearch (Ctrl+K), and Formula-Safe CSV Audit Export.
/// </summary>
public class AdminCommandStudioTests
{
    private static string ExtractCsrf(string html)
    {
        var m = Regex.Match(html, "name=\"__RequestVerificationToken\"[^>]*value=\"([^\"]+)\"");
        if (!m.Success)
        {
            m = Regex.Match(html, "<meta\\s+name=\"csrf-token\"\\s+content=\"([^\"]+)\"");
        }
        Assert.True(m.Success, "Expected anti-forgery token in HTML response.");
        return WebUtility.HtmlDecode(m.Groups[1].Value);
    }

    private static async Task<string> SeedUserWithRoleAsync(RequirementsWebFactory app, string email, string? adminRole)
    {
        using var scope = app.Services.CreateScope();
        var um = scope.ServiceProvider.GetRequiredService<UserManager<ApplicationUser>>();
        var rm = scope.ServiceProvider.GetRequiredService<RoleManager<IdentityRole>>();
        await AdminBootstrap.EnsureAdminRolesSeededAsync(rm);

        var user = new ApplicationUser
        {
            UserName = email,
            Email = email,
            FullName = $"Test {adminRole ?? "User"}",
            EmailConfirmed = true
        };
        var created = await um.CreateAsync(user, "StrongPass@2026");
        Assert.True(created.Succeeded);

        if (!string.IsNullOrWhiteSpace(adminRole))
        {
            Assert.True((await um.AddToRoleAsync(user, adminRole)).Succeeded);
            if (adminRole == AdminRoles.SuperAdmin)
            {
                await um.AddToRoleAsync(user, AdminRoles.PlatformAdmin);
            }
        }

        return user.Id;
    }

    // =========================================================================
    // 1. 4-TIER RBAC ACCESS MATRIX & PRIVILEGE ESCALATION PROTECTION
    // =========================================================================

    [Fact]
    public async Task RbacMatrix_StrictlyEnforces4AdminTiers_AndBlocksPrivilegeEscalation()
    {
        using var app = new RequirementsWebFactory();
        await app.Seed();

        var superId = await SeedUserWithRoleAsync(app, "super@studio.test", AdminRoles.SuperAdmin);
        var platformId = await SeedUserWithRoleAsync(app, "platform@studio.test", AdminRoles.PlatformAdmin);
        var opsId = await SeedUserWithRoleAsync(app, "ops@studio.test", AdminRoles.OperationsMod);
        var modId = await SeedUserWithRoleAsync(app, "mod@studio.test", AdminRoles.ContentModerator);
        var regularId = await SeedUserWithRoleAsync(app, "regular@studio.test", null);

        // Regular user -> 403 on EVERY admin endpoint
        using var regularClient = app.Client(regularId);
        foreach (var route in new[] { "/Admin/Dashboard", "/Admin/Users", "/Admin/Teams", "/Admin/Moderation", "/Admin/PitchVenues", "/Admin/Settings", "/Admin/AuditLogs", "/Admin/QuickSearch" })
        {
            var res = await regularClient.GetAsync(route);
            Assert.Equal(HttpStatusCode.Forbidden, res.StatusCode);
        }

        // OperationsMod -> allowed on Dashboard, Pitches, Referees, QuickSearch; 403 on Users, Teams, Moderation, Coins, Settings, AuditLogs
        using var opsClient = app.Client(opsId);
        Assert.Equal(HttpStatusCode.OK, (await opsClient.GetAsync("/Admin/Dashboard")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await opsClient.GetAsync("/Admin/PitchVenues")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await opsClient.GetAsync("/Admin/PitchBookingRequests")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await opsClient.GetAsync("/Admin/Referees")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await opsClient.GetAsync("/Admin/RefereeRequests")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await opsClient.GetAsync("/Admin/Users")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await opsClient.GetAsync("/Admin/Teams")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await opsClient.GetAsync("/Admin/Moderation")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await opsClient.GetAsync("/Admin/CoinDistribution")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await opsClient.GetAsync("/Admin/Settings")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await opsClient.GetAsync("/Admin/AuditLogs")).StatusCode);

        // ContentModerator -> allowed on Dashboard, Moderation, Index; 403 on Users, Teams, Pitches, Referees, Coins, Settings, AuditLogs
        using var modClient = app.Client(modId);
        Assert.Equal(HttpStatusCode.OK, (await modClient.GetAsync("/Admin/Dashboard")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await modClient.GetAsync("/Admin/Moderation")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await modClient.GetAsync("/Admin/Index")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await modClient.GetAsync("/Admin/Users")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await modClient.GetAsync("/Admin/PitchVenues")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await modClient.GetAsync("/Admin/Settings")).StatusCode);

        // PlatformAdmin -> can view Users/Settings/AuditLogs, MUST get 403 on SuperAdmin-only UpdateUserRole & SaveOpsSettings
        using var platformClient = app.Client(platformId);
        var platformUsersHtml = await platformClient.GetStringAsync("/Admin/Users");
        var platformCsrf = ExtractCsrf(platformUsersHtml);
        Assert.Equal(HttpStatusCode.OK, (await platformClient.GetAsync("/Admin/Settings")).StatusCode);

        var escalateRole = await platformClient.PostAsync("/Admin/UpdateUserRole", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["__RequestVerificationToken"] = platformCsrf,
            ["userId"] = regularId,
            ["newRole"] = AdminRoles.SuperAdmin,
            ["reason"] = "Attempted escalation"
        }));
        Assert.Equal(HttpStatusCode.Forbidden, escalateRole.StatusCode);

        var mutateSettings = await platformClient.PostAsync("/Admin/SaveOpsSettings", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["__RequestVerificationToken"] = platformCsrf,
            ["maintenanceMode"] = "true"
        }));
        Assert.Equal(HttpStatusCode.Forbidden, mutateSettings.StatusCode);

        // SuperAdmin -> succeeds assigning OperationsMod to regular user, rotates SecurityStamp, records AdminAuditLog
        string stampBefore;
        using (var scope = app.Services.CreateScope())
        {
            var um = scope.ServiceProvider.GetRequiredService<UserManager<ApplicationUser>>();
            stampBefore = (await um.GetSecurityStampAsync((await um.FindByIdAsync(regularId))!))!;
        }

        using var superClient = app.Client(superId);
        var superUsersHtml = await superClient.GetStringAsync("/Admin/Users");
        var superCsrf = ExtractCsrf(superUsersHtml);

        var promoteRes = await superClient.PostAsync("/Admin/UpdateUserRole", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["__RequestVerificationToken"] = superCsrf,
            ["userId"] = regularId,
            ["newRole"] = AdminRoles.OperationsMod,
            ["reason"] = "Bo nhiem dieu phoi san Ha Noi"
        }));
        Assert.Equal(HttpStatusCode.Redirect, promoteRes.StatusCode);

        using (var scope = app.Services.CreateScope())
        {
            var um = scope.ServiceProvider.GetRequiredService<UserManager<ApplicationUser>>();
            var auth = scope.ServiceProvider.GetRequiredService<ITeamAuthorizationService>();
            var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();

            var updatedUser = await um.FindByIdAsync(regularId);
            Assert.Equal(AdminRoles.OperationsMod, await auth.GetHighestAdminRoleAsync(regularId));
            Assert.NotEqual(stampBefore, await um.GetSecurityStampAsync(updatedUser!));
            Assert.True(await db.AdminAuditLogs.AnyAsync(l => l.Action == "USER.ROLE_CHANGE" && l.TargetId == regularId));
        }

        // Last SuperAdmin protection: SuperAdmin CANNOT demote or lock the sole SuperAdmin
        await superClient.PostAsync("/Admin/UpdateUserRole", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["__RequestVerificationToken"] = superCsrf,
            ["userId"] = superId,
            ["newRole"] = "User",
            ["reason"] = "Accidental self-demotion"
        }));

        await superClient.PostAsync("/Admin/ToggleUserLock", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["__RequestVerificationToken"] = superCsrf,
            ["userId"] = superId,
            ["lockAccount"] = "true",
            ["reason"] = "Accidental self-lock"
        }));

        using (var scope = app.Services.CreateScope())
        {
            var auth = scope.ServiceProvider.GetRequiredService<ITeamAuthorizationService>();
            var um = scope.ServiceProvider.GetRequiredService<UserManager<ApplicationUser>>();
            Assert.True(await auth.IsSuperAdminAsync(superId));
            Assert.Null((await um.FindByIdAsync(superId))!.LockoutEnd);
        }
    }

    // =========================================================================
    // 2. SAFE ONE-TIME SUPERADMIN PROMOTE FOR EXISTING REGISTERED ACCOUNT
    // =========================================================================

    [Fact]
    public async Task AdminBootstrap_PromotesAlreadyRegisteredOwner_WithoutOverwritingPassword()
    {
        using var app = new RequirementsWebFactory();
        await app.Seed();

        var existingId = await SeedUserWithRoleAsync(app, "founder@aloball.vn", null);

        await AdminBootstrap.ProvisionSuperAdminAsync(app.Services, overrideEmail: "founder@aloball.vn", overridePassword: null);

        using var scope = app.Services.CreateScope();
        var um = scope.ServiceProvider.GetRequiredService<UserManager<ApplicationUser>>();
        var auth = scope.ServiceProvider.GetRequiredService<ITeamAuthorizationService>();

        var founder = await um.FindByIdAsync(existingId);
        Assert.NotNull(founder);
        Assert.True(await um.CheckPasswordAsync(founder!, "StrongPass@2026")); // Password untouched
        Assert.True(await auth.IsSuperAdminAsync(existingId));
        Assert.True(await auth.IsPlatformAdminAsync(existingId));
    }

    // =========================================================================
    // 3. NO-CODE SETTINGS: MAINTENANCE 503 GATE, LIVE BANNER & LEGAL OVERRIDE
    // =========================================================================

    [Fact]
    public async Task NoCodeSettings_ControlsMaintenance503_LiveBanner_AndLegalDisclosureInRealTime()
    {
        using var app = new RequirementsWebFactory();
        await app.Seed();
        var superId = await SeedUserWithRoleAsync(app, "super-set@studio.test", AdminRoles.SuperAdmin);

        using var superClient = app.Client(superId);
        using var anonClient = app.Client(null);

        var settingsHtml = await superClient.GetStringAsync("/Admin/Settings?tab=ops");
        var csrf = ExtractCsrf(settingsHtml);

        // Turn ON MaintenanceMode + Global Announcement Banner
        var saveOps = await superClient.PostAsync("/Admin/SaveOpsSettings", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["__RequestVerificationToken"] = csrf,
            ["requireConfirmedEmailOnLogin"] = "false",
            ["requireVerifiedPhoneForPublicPosts"] = "true",
            ["maintenanceMode"] = "true",
            ["maintenanceMessage"] = "Nang cap may chu 5 phut",
            ["bannerEnabled"] = "true",
            ["bannerText"] = "Giai AloBall Summer Cup 2026 mo dang ky!",
            ["bannerType"] = "success"
        }));
        Assert.Equal(HttpStatusCode.Redirect, saveOps.StatusCode);

        // Save Legal Entity & PolicyVersion No-Code overrides
        var saveLegal = await superClient.PostAsync("/Admin/SaveLegalSettings", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["__RequestVerificationToken"] = csrf,
            ["entityName"] = "Cong ty TNHH The thao AloBall VN",
            ["taxCode"] = "0109988776",
            ["address"] = "Cau Giay, Ha Noi",
            ["legalRepresentative"] = "Nguyen Hoang Tung",
            ["supportEmail"] = "support@aloball.vn",
            ["privacyEmail"] = "dpo@aloball.vn",
            ["legalEmail"] = "legal@aloball.vn",
            ["securityEmail"] = "sec@aloball.vn",
            ["hotline"] = "19008866",
            ["currentPolicyVersion"] = "2026-12-20"
        }));
        Assert.Equal(HttpStatusCode.Redirect, saveLegal.StatusCode);

        // While MaintenanceMode = true: regular visitor gets 503, Admin & /api/health & /Account/Login still get 200
        var anonExplore = await anonClient.GetAsync("/kham-pha");
        Assert.Equal(HttpStatusCode.ServiceUnavailable, anonExplore.StatusCode);
        Assert.Contains("Nang cap may chu 5 phut", await anonExplore.Content.ReadAsStringAsync());

        Assert.Equal(HttpStatusCode.OK, (await anonClient.GetAsync("/api/health")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await anonClient.GetAsync("/Account/Login")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await superClient.GetAsync("/Admin/Dashboard")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await superClient.GetAsync("/kham-pha")).StatusCode);

        // Turn OFF MaintenanceMode via QuickToggleSetting
        var toggleOff = await superClient.PostAsync("/Admin/QuickToggleSetting", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["__RequestVerificationToken"] = csrf,
            ["key"] = SystemSettingKeys.MaintenanceMode,
            ["value"] = "false"
        }));
        Assert.Equal(HttpStatusCode.Redirect, toggleOff.StatusCode);

        // Anonymous visitor now gets 200 with Live Banner AND dynamic Legal Entity + Policy Version!
        var exploreLive = WebUtility.HtmlDecode(await anonClient.GetStringAsync("/kham-pha"));
        Assert.Contains("Giai AloBall Summer Cup 2026 mo dang ky!", exploreLive);
        Assert.Contains("Cong ty TNHH The thao AloBall VN", exploreLive);
        Assert.Contains("0109988776", exploreLive);

        var privacyLive = WebUtility.HtmlDecode(await anonClient.GetStringAsync("/Home/Privacy"));
        Assert.Contains("2026-12-20", privacyLive);
        Assert.Contains("dpo@aloball.vn", privacyLive);
    }

    // =========================================================================
    // 4. DYNAMIC BANNED KEYWORDS, 24H REPORT TAKEDOWN, QUICKSEARCH & SAFE CSV
    // =========================================================================

    [Fact]
    public async Task DynamicKeywords_ModerationTakedown_QuickSearch_AndFormulaSafeAuditCsv_WorkEndToEnd()
    {
        using var app = new RequirementsWebFactory();
        await app.Seed();
        var superId = await SeedUserWithRoleAsync(app, "super-mod@studio.test", AdminRoles.SuperAdmin);
        var modId = await SeedUserWithRoleAsync(app, "mod-24h@studio.test", AdminRoles.ContentModerator);

        // Create a matchmaking post + violation report in DB
        Guid postId = Guid.NewGuid();
        Guid reportId = Guid.NewGuid();
        await app.WithDb(async db =>
        {
            db.MatchmakingPosts.Add(new MatchmakingPost
            {
                Id = postId,
                TeamId = app.TeamA,
                Area = "Cau Giay",
                MatchDate = DateTime.UtcNow.AddDays(1),
                StartTime = TimeSpan.FromHours(19),
                EndTime = TimeSpan.FromHours(20.5),
                Notes = "Bai dang vi pham cho xu ly",
                Status = MatchmakingStatus.Open
            });
            db.ContentViolationReports.Add(new ContentViolationReport
            {
                Id = reportId,
                ReporterUserId = "member",
                TargetType = "MatchmakingPost",
                TargetId = postId,
                ReasonCategory = "Gambling",
                Details = "Co dau hieu ca do",
                Status = ContentReportStatus.Pending,
                CreatedAtUtc = DateTime.UtcNow.AddHours(-2)
            });
            db.AdminAuditLogs.Add(new AdminAuditLog
            {
                ActorUserId = superId,
                ActorEmail = "super-mod@studio.test",
                ActorRole = AdminRoles.SuperAdmin,
                Action = "TEST.FORMULA",
                TargetType = "System",
                Reason = "=CMD|' /C calc'!A0"
            });
            await db.SaveChangesAsync();
        });

        using var modClient = app.Client(modId);
        var modHtml = await modClient.GetStringAsync("/Admin/Moderation");
        var modCsrf = ExtractCsrf(modHtml);

        // 4a. ContentModerator adds dynamic banned keyword "sunwin88"
        var addKw = await modClient.PostAsync("/Admin/AddBannedKeyword", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["__RequestVerificationToken"] = modCsrf,
            ["keyword"] = "SunWin88",
            ["category"] = "Gambling"
        }));
        Assert.Equal(HttpStatusCode.Redirect, addKw.StatusCode);

        using (var scope = app.Services.CreateScope())
        {
            var moderation = scope.ServiceProvider.GetRequiredService<IContentModerationService>();
            var check = moderation.EvaluateText("Moi vao choi sunwin88 ngay hom nay");
            Assert.False(check.IsAllowed);
            Assert.Equal("dynamic:sunwin88", check.MatchedRule);
        }

        // 4b. ContentModerator takes down offending MatchmakingPost within 24h SLA
        var resolveRes = await modClient.PostAsync("/Admin/ResolveViolationReport", new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["__RequestVerificationToken"] = modCsrf,
            ["reportId"] = reportId.ToString(),
            ["status"] = ContentReportStatus.ActionTaken.ToString(),
            ["takedownContent"] = "true",
            ["lockAuthor"] = "false",
            ["adminNote"] = "Da go bai theo ND 147"
        }));
        Assert.Equal(HttpStatusCode.Redirect, resolveRes.StatusCode);

        await app.WithDb(async db =>
        {
            var post = await db.MatchmakingPosts.FindAsync(postId);
            Assert.Equal(MatchmakingStatus.Cancelled, post!.Status);
            var rpt = await db.ContentViolationReports.FindAsync(reportId);
            Assert.Equal(ContentReportStatus.ActionTaken, rpt!.Status);
        });

        // 4c. SuperAdmin tests Ctrl+K QuickSearch JSON & Formula-Safe Audit CSV Export
        using var superClient = app.Client(superId);
        var searchJson = await superClient.GetStringAsync("/Admin/QuickSearch?q=super-mod");
        using (var doc = JsonDocument.Parse(searchJson))
        {
            Assert.True(doc.RootElement.GetProperty("items").GetArrayLength() >= 1);
        }

        var csvRes = await superClient.GetAsync("/Admin/ExportAuditCsv");
        Assert.Equal(HttpStatusCode.OK, csvRes.StatusCode);
        Assert.Contains("no-store", csvRes.Headers.CacheControl?.ToString() ?? "");
        var csvText = await csvRes.Content.ReadAsStringAsync();
        Assert.Contains("\"'=CMD|' /C calc'!A0\"", csvText); // Neutralized CWE-1236 formula injection!
    }
}
