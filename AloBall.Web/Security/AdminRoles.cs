namespace AloBall.Web.Security;

/// <summary>
/// 4-tier Platform Administration RBAC hierarchy for AloBall Command Studio.
/// Higher tiers inherit operational capabilities while strictly reserving role governance
/// and No-Code system settings exclusively to SuperAdmin.
/// </summary>
public static class AdminRoles
{
    public const string SuperAdmin = "SuperAdmin";
    public const string PlatformAdmin = "PlatformAdmin";
    public const string OperationsMod = "OperationsMod";
    public const string ContentModerator = "ContentModerator";
    public const string LegacyAdmin = "Admin";

    public static readonly string[] AllAdminRoles =
    [
        SuperAdmin,
        PlatformAdmin,
        OperationsMod,
        ContentModerator
    ];

    public static readonly string[] AssignableOptions =
    [
        SuperAdmin,
        PlatformAdmin,
        OperationsMod,
        ContentModerator,
        "User"
    ];

    public static bool IsAdminRole(string? role) =>
        !string.IsNullOrWhiteSpace(role) &&
        (role.Equals(SuperAdmin, StringComparison.OrdinalIgnoreCase) ||
         role.Equals(PlatformAdmin, StringComparison.OrdinalIgnoreCase) ||
         role.Equals(OperationsMod, StringComparison.OrdinalIgnoreCase) ||
         role.Equals(ContentModerator, StringComparison.OrdinalIgnoreCase) ||
         role.Equals(LegacyAdmin, StringComparison.OrdinalIgnoreCase));

    public static string NormalizeDisplayRole(string? role) =>
        role switch
        {
            var r when string.Equals(r, SuperAdmin, StringComparison.OrdinalIgnoreCase) => SuperAdmin,
            var r when string.Equals(r, PlatformAdmin, StringComparison.OrdinalIgnoreCase) => PlatformAdmin,
            var r when string.Equals(r, LegacyAdmin, StringComparison.OrdinalIgnoreCase) => PlatformAdmin,
            var r when string.Equals(r, OperationsMod, StringComparison.OrdinalIgnoreCase) => OperationsMod,
            var r when string.Equals(r, ContentModerator, StringComparison.OrdinalIgnoreCase) => ContentModerator,
            _ => "User"
        };

    public static int GetRank(string? role) =>
        NormalizeDisplayRole(role) switch
        {
            SuperAdmin => 4,
            PlatformAdmin => 3,
            OperationsMod => 2,
            ContentModerator => 2,
            _ => 0
        };

    public static string GetVietnameseTitle(string? role) =>
        NormalizeDisplayRole(role) switch
        {
            SuperAdmin => "SuperAdmin (Chủ hệ thống)",
            PlatformAdmin => "PlatformAdmin (Quản trị vận hành)",
            OperationsMod => "OperationsMod (Sân & Trọng tài)",
            ContentModerator => "ContentModerator (Kiểm duyệt 24h)",
            _ => "Người dùng"
        };

    // Permission checks based on resolved highest admin role
    public static bool CanAccessPortal(string? role) => GetRank(role) >= 2;
    public static bool CanManageUsers(string? role) => GetRank(role) >= 3;
    public static bool CanAssignAdminRoles(string? role) => NormalizeDisplayRole(role) == SuperAdmin;
    public static bool CanManageTeams(string? role) => GetRank(role) >= 3;
    public static bool CanManageCoins(string? role) => GetRank(role) >= 3;
    public static bool CanViewSettings(string? role) => GetRank(role) >= 3;
    public static bool CanEditSettings(string? role) => NormalizeDisplayRole(role) == SuperAdmin;
    public static bool CanViewAuditLogs(string? role) => GetRank(role) >= 3;
    public static bool CanManageOperations(string? role) =>
        NormalizeDisplayRole(role) is SuperAdmin or PlatformAdmin or OperationsMod;
    public static bool CanModerateContent(string? role) =>
        NormalizeDisplayRole(role) is SuperAdmin or PlatformAdmin or ContentModerator;
}
