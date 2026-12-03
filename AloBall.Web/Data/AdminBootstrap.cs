using AloBall.Web.Data.Entities;
using AloBall.Web.Security;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using System.Security.Claims;

namespace AloBall.Web.Data;

/// <summary>
/// Safe one-time SuperAdmin bootstrap & role initializer for Production.
/// - Seeds all 4 RBAC roles (SuperAdmin, PlatformAdmin, OperationsMod, ContentModerator).
/// - If SUPER_ADMIN_EMAIL (or SUPER_ADMIN_PROMOTE_EMAIL) matches an ALREADY-REGISTERED user
///   and no SuperAdmin exists yet, safely promotes that existing account to SuperAdmin without touching its password.
/// - Otherwise, if SUPER_ADMIN_EMAIL + SUPER_ADMIN_PASSWORD are provided and no PlatformAdmin/SuperAdmin exists,
///   creates the initial SuperAdmin account securely.
/// </summary>
public static class AdminBootstrap
{
    public const string SuperAdminRole = AdminRoles.SuperAdmin;
    public const string PlatformAdminRole = AdminRoles.PlatformAdmin;
    public const string PlatformAdminClaimType = AdminRoles.PlatformAdmin;
    private static readonly SemaphoreSlim _bootstrapLock = new(1, 1);

    public static async Task EnsureAdminRolesSeededAsync(RoleManager<IdentityRole> roleManager)
    {
        foreach (var roleName in AdminRoles.AllAdminRoles)
        {
            if (!await roleManager.RoleExistsAsync(roleName))
            {
                await roleManager.CreateAsync(new IdentityRole(roleName));
            }
        }
    }

    public static async Task ProvisionSuperAdminAsync(
        IServiceProvider serviceProvider,
        string? overrideEmail = null,
        string? overridePassword = null)
    {
        await _bootstrapLock.WaitAsync();
        try
        {
            using var scope = serviceProvider.CreateScope();
            var userManager = scope.ServiceProvider.GetRequiredService<UserManager<ApplicationUser>>();
            var roleManager = scope.ServiceProvider.GetRequiredService<RoleManager<IdentityRole>>();
            var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
            var logger = scope.ServiceProvider.GetService<ILoggerFactory>()?.CreateLogger("AdminBootstrap");

            // Always ensure all 4 RBAC roles exist in AspNetRoles
            await EnsureAdminRolesSeededAsync(roleManager);

            var promoteEmail = Environment.GetEnvironmentVariable("SUPER_ADMIN_PROMOTE_EMAIL")?.Trim();
            var adminEmail = (overrideEmail
                ?? promoteEmail
                ?? Environment.GetEnvironmentVariable("SUPER_ADMIN_EMAIL")
                ?? Environment.GetEnvironmentVariable("ADMIN_EMAIL"))?.Trim();
            var adminPassword = overridePassword
                ?? Environment.GetEnvironmentVariable("SUPER_ADMIN_PASSWORD")
                ?? Environment.GetEnvironmentVariable("ADMIN_PASSWORD");

            if (string.IsNullOrWhiteSpace(adminEmail))
            {
                return;
            }

            // Check if any SuperAdmin already exists
            var superRole = await roleManager.FindByNameAsync(SuperAdminRole);
            bool anySuperAdminExists = superRole != null && await db.UserRoles.AnyAsync(ur => ur.RoleId == superRole.Id);

            // 1. Check if target email already exists in AspNetUsers
            var existingUser = await userManager.FindByEmailAsync(adminEmail)
                ?? await userManager.FindByNameAsync(adminEmail);

            if (existingUser != null)
            {
                // Safe one-time promotion for an already-registered owner account ONLY when no SuperAdmin exists yet
                if (!anySuperAdminExists && (overridePassword == null || !string.IsNullOrWhiteSpace(promoteEmail)))
                {
                    await GrantSuperAdminRoleAndClaimsAsync(userManager, existingUser);
                    logger?.LogInformation("Safe one-time SuperAdmin promotion completed for existing account: {Email}",
                        InputSecurityHelper.SanitizeLogValue(adminEmail, 128));
                }
                return;
            }

            // 2. Creating a brand-new SuperAdmin requires a strong password AND no existing PlatformAdmin/SuperAdmin
            if (string.IsNullOrWhiteSpace(adminPassword))
            {
                return;
            }

            if (anySuperAdminExists)
            {
                logger?.LogInformation("Admin bootstrap skipped: SuperAdmin role is already assigned.");
                return;
            }

            var adminRole = await roleManager.FindByNameAsync(PlatformAdminRole);
            if (adminRole != null && await db.UserRoles.AnyAsync(ur => ur.RoleId == adminRole.Id))
            {
                logger?.LogInformation("Admin bootstrap skipped: PlatformAdmin role is already assigned to an existing user.");
                return;
            }

            var claimAssigned = await db.UserClaims.AnyAsync(uc =>
                uc.ClaimType == PlatformAdminClaimType ||
                uc.ClaimType == SuperAdminRole ||
                (uc.ClaimType == ClaimTypes.Role && (uc.ClaimValue == PlatformAdminRole || uc.ClaimValue == SuperAdminRole)));
            if (claimAssigned)
            {
                logger?.LogInformation("Admin bootstrap skipped: Admin claim is already assigned to an existing user.");
                return;
            }

            // 3. Create initial SuperAdmin user with Identity password hashing
            var newAdmin = new ApplicationUser
            {
                UserName = adminEmail,
                Email = adminEmail,
                FullName = "Super Administrator",
                EmailConfirmed = true,
                HasCompletedOnboarding = true,
                OnboardingCompletedAt = DateTime.UtcNow
            };

            var result = await userManager.CreateAsync(newAdmin, adminPassword);
            if (result.Succeeded)
            {
                await GrantSuperAdminRoleAndClaimsAsync(userManager, newAdmin);
                logger?.LogInformation("Super Admin bootstrap completed successfully for account: {Email}",
                    InputSecurityHelper.SanitizeLogValue(adminEmail, 128));
            }
            else if (result.Errors.Any(e => e.Code == "DuplicateUserName" || e.Code == "DuplicateEmail"))
            {
                logger?.LogInformation("Concurrent bootstrap safely detected: user {Email} already created.",
                    InputSecurityHelper.SanitizeLogValue(adminEmail, 128));
            }
            else
            {
                logger?.LogWarning("Super Admin bootstrap failed: {Errors}",
                    string.Join(", ", result.Errors.Select(e => e.Description)));
            }
        }
        catch (Exception ex)
        {
            var logger = serviceProvider.GetService<ILoggerFactory>()?.CreateLogger("AdminBootstrap");
            logger?.LogError(ex, "Error occurred during AdminBootstrap.ProvisionSuperAdminAsync.");
        }
        finally
        {
            _bootstrapLock.Release();
        }
    }

    private static async Task GrantSuperAdminRoleAndClaimsAsync(UserManager<ApplicationUser> userManager, ApplicationUser user)
    {
        if (!await userManager.IsInRoleAsync(user, SuperAdminRole))
            await userManager.AddToRoleAsync(user, SuperAdminRole);
        if (!await userManager.IsInRoleAsync(user, PlatformAdminRole))
            await userManager.AddToRoleAsync(user, PlatformAdminRole);

        var existingClaims = await userManager.GetClaimsAsync(user);
        if (!existingClaims.Any(c => c.Type == SuperAdminRole && c.Value == "true"))
            await userManager.AddClaimAsync(user, new Claim(SuperAdminRole, "true"));
        if (!existingClaims.Any(c => c.Type == PlatformAdminClaimType && c.Value == "true"))
            await userManager.AddClaimAsync(user, new Claim(PlatformAdminClaimType, "true"));
        if (!existingClaims.Any(c => c.Type == ClaimTypes.Role && c.Value == SuperAdminRole))
            await userManager.AddClaimAsync(user, new Claim(ClaimTypes.Role, SuperAdminRole));

        await userManager.UpdateSecurityStampAsync(user);
    }
}
