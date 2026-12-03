using System.Net;
using AloBall.Web.Models;

namespace AloBall.Tests;

public class GenZStudentUxUpgradeTests
{
    [Fact]
    public async Task PublicDiscoveryAndGuestPreviews_HaveZeroDevLeaks_AndOpenBeforeLogin()
    {
        using var app = new RequirementsWebFactory();
        await app.Seed();
        using var guest = app.Client(null);

        // 1. /Contact & /Concierge must be browseable by guests (no premature auth redirect!)
        var contactRes = await guest.GetAsync("/Contact");
        Assert.Equal(HttpStatusCode.OK, contactRes.StatusCode);
        var contactHtml = WebUtility.HtmlDecode(await contactRes.Content.ReadAsStringAsync());
        Assert.Contains("Đặt sân 3 chạm", contactHtml);

        var conciergeRes = await guest.GetAsync("/Concierge");
        Assert.Equal(HttpStatusCode.OK, conciergeRes.StatusCode);
        var conciergeHtml = WebUtility.HtmlDecode(await conciergeRes.Content.ReadAsStringAsync());
        Assert.Contains("AloBall Free", conciergeHtml);
        Assert.Contains("Club Plus", conciergeHtml);
        Assert.Contains("Club Pro", conciergeHtml);

        // 2. Landing page offers direct solo-player pickup entry
        var landingHtml = WebUtility.HtmlDecode(await guest.GetStringAsync("/"));
        Assert.Contains("/LoanMarket", landingHtml);
        Assert.Contains("/Matchmaking", landingHtml);
        Assert.Contains("Tìm kèo đá ké", landingHtml);
        Assert.DoesNotContain("ALOBALL_LEGAL_", landingHtml);

        // 3. Explore surfaces pickup ("đá ké") listings
        var exploreHtml = WebUtility.HtmlDecode(await guest.GetStringAsync("/kham-pha"));
        Assert.Contains("Đội đang thiếu người", exploreHtml);
        Assert.DoesNotContain("ALOBALL_LEGAL_", exploreHtml);

        // 4. LoanMarket has clear AB Coin explainer, Vietnamese title, and no "Chân Chân" duplication
        var loanHtml = WebUtility.HtmlDecode(await guest.GetStringAsync("/LoanMarket"));
        Assert.Contains("AB Coin là điểm uy tín MIỄN PHÍ", loanHtml);
        Assert.Contains("Chợ Cầu Thủ Đá Ké & Mượn Quân", loanHtml);
        Assert.DoesNotContain("Mercenary Market", loanHtml);
        Assert.DoesNotContain("Chân Chân", loanHtml);

        // 5. Tournaments, PartnerPortal, Leaderboard have zero PHASE 4A/4B or typo leaks
        var tournamentsHtml = WebUtility.HtmlDecode(await guest.GetStringAsync("/Tournaments"));
        Assert.DoesNotContain("PHASE 4A", tournamentsHtml);

        var partnerHtml = WebUtility.HtmlDecode(await guest.GetStringAsync("/PartnerPortal"));
        Assert.DoesNotContain("PHASE 4B", partnerHtml);

        var leaderboardHtml = WebUtility.HtmlDecode(await guest.GetStringAsync("/Leaderboard"));
        Assert.DoesNotContain("ĐIỂM Ảo", leaderboardHtml);
        Assert.Contains("CHỐNG CÀY ĐIỂM ẢO", leaderboardHtml);
    }

    [Fact]
    public void PersonalScheduleConflictDetector_FlagsOverlappingMultiTeamGames_AndIgnoresSafeGaps()
    {
        var day = new DateTime(2026, 12, 10, 0, 0, 0);
        var items = new List<PersonalScheduleItemDto>
        {
            new() { StartAt = day.AddHours(19), SourceType = "Điểm danh CLB", TeamName = "FC Lớp CNTT-K69", Title = "Đá nội bộ" },
            new() { StartAt = day.AddHours(20), SourceType = "Kèo đá ké", TeamName = "FC Cầu Giấy", Title = "Đá tăng cường (MID)" },
            new() { StartAt = day.AddDays(2).AddHours(19), SourceType = "Trận đấu CLB", TeamName = "FC Bạn Cấp 3", Title = "vs Old Boys" }
        };

        int conflicts = PersonalScheduleItemDto.DetectConflicts(items);
        Assert.Equal(2, conflicts);
        Assert.True(items[0].HasConflict);
        Assert.True(items[1].HasConflict);
        Assert.Contains("FC Cầu Giấy", items[0].ConflictNote);
        Assert.Contains("FC Lớp CNTT-K69", items[1].ConflictNote);
        Assert.False(items[2].HasConflict);
        Assert.Null(items[2].ConflictNote);
    }

    [Fact]
    public void ResolveSafeLogoUrl_DropsMissingLocalUploads_PreservesValidExternalAndStatic()
    {
        var tempRoot = Path.Combine(Path.GetTempPath(), "aloball-logo-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(tempRoot);
        try
        {
            Assert.Null(AloBall.Web.Services.AloballStarsService.ResolveSafeLogoUrl("/uploads/teams/missing.png", tempRoot));
            Assert.Equal("https://cdn.example.com/logo.png", AloBall.Web.Services.AloballStarsService.ResolveSafeLogoUrl("https://cdn.example.com/logo.png", tempRoot));
            Assert.Equal("/images/default-team.png", AloBall.Web.Services.AloballStarsService.ResolveSafeLogoUrl("/images/default-team.png", tempRoot));
        }
        finally
        {
            Directory.Delete(tempRoot, recursive: true);
        }
    }
}
