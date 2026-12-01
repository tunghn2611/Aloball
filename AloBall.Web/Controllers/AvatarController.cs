using AloBall.Web.Data;
using AloBall.Web.Data.Entities;
using AloBall.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace AloBall.Web.Controllers;

[Route("api/avatar")]
public class AvatarController : Controller
{
    private readonly ApplicationDbContext _db;
    private readonly UserManager<ApplicationUser> _userManager;
    private readonly ITeamAuthorizationService _auth;
    private readonly IAiMiniFaceService _miniFaceService;

    public AvatarController(
        ApplicationDbContext db,
        UserManager<ApplicationUser> userManager,
        ITeamAuthorizationService auth,
        IAiMiniFaceService miniFaceService)
    {
        _db = db;
        _userManager = userManager;
        _auth = auth;
        _miniFaceService = miniFaceService;
    }

    [HttpPost("mini-face")]
    [Authorize]
    public async Task<IActionResult> SaveMiniFace([FromBody] MiniFaceUploadRequest? request, CancellationToken ct)
    {
        var currentUser = await _userManager.GetUserAsync(User);
        if (currentUser == null) return Unauthorized(new { error = "Vui lòng đăng nhập để cập nhật ảnh đại diện." });

        if (request == null)
            return BadRequest(new { error = "Dữ liệu tải lên không hợp lệ." });

        // Verify real face + decode valid image bytes
        var processed = await _miniFaceService.ValidateAndProcessAsync(request, ct);
        if (!processed.Success || string.IsNullOrEmpty(processed.FinalDataUrl))
        {
            int statusCode = processed.IsFaceValidationFailure
                ? StatusCodes.Status422UnprocessableEntity
                : StatusCodes.Status400BadRequest;
            return StatusCode(statusCode, new
            {
                error = processed.ErrorMessage ?? AiMiniFaceService.RealFaceRequiredError,
                code = processed.IsFaceValidationFailure ? "REAL_FACE_REQUIRED" : "INVALID_IMAGE"
            });
        }

        if (request.PlayerId.HasValue)
        {
            var player = await _db.Players
                .Include(p => p.LinkedUser)
                .FirstOrDefaultAsync(p => p.Id == request.PlayerId.Value, ct);
            if (player == null)
                return NotFound(new { error = "Không tìm thấy hồ sơ cầu thủ." });

            bool isSelf = string.Equals(player.LinkedUserId, currentUser.Id, StringComparison.Ordinal);
            bool isManager = await _auth.HasManagerAccessAsync(player.TeamId, currentUser.Id);
            bool isAdmin = await _auth.IsPlatformAdminAsync(currentUser.Id);
            if (!isSelf && !isManager && !isAdmin)
                return Forbid();

            player.PhotoUrl = processed.FinalDataUrl;
            player.PublicPhoto = true;

            // Sync to linked user & other linked player cards owned by the same user
            if (!string.IsNullOrEmpty(player.LinkedUserId))
            {
                var linkedUser = player.LinkedUser ?? await _db.Users.FirstOrDefaultAsync(u => u.Id == player.LinkedUserId, ct);
                if (linkedUser != null)
                {
                    linkedUser.AvatarUrl = processed.FinalDataUrl;
                }

                var otherLinked = await _db.Players
                    .Where(p => p.LinkedUserId == player.LinkedUserId && p.Id != player.Id && string.IsNullOrEmpty(p.PhotoUrl))
                    .ToListAsync(ct);
                foreach (var op in otherLinked)
                {
                    op.PhotoUrl = processed.FinalDataUrl;
                    op.PublicPhoto = true;
                }
            }

            await _db.SaveChangesAsync(ct);

            return Ok(new
            {
                success = true,
                avatarUrl = processed.FinalDataUrl,
                playerId = player.Id,
                engine = processed.EngineUsed,
                message = "Đã tạo và lưu FIFA Mini Face thành công!"
            });
        }
        else
        {
            ApplicationUser targetUser = currentUser;
            if (!string.IsNullOrWhiteSpace(request.UserId) && !string.Equals(request.UserId, currentUser.Id, StringComparison.Ordinal))
            {
                if (!await _auth.IsPlatformAdminAsync(currentUser.Id))
                    return Forbid();

                var found = await _userManager.FindByIdAsync(request.UserId);
                if (found == null)
                    return NotFound(new { error = "Không tìm thấy người dùng." });
                targetUser = found;
            }

            targetUser.AvatarUrl = processed.FinalDataUrl;
            var updateResult = await _userManager.UpdateAsync(targetUser);
            if (!updateResult.Succeeded)
            {
                return StatusCode(500, new { error = "Không thể lưu ảnh đại diện vào hồ sơ tài khoản." });
            }

            // Sync avatar to all linked Player profiles across clubs
            var linkedPlayers = await _db.Players
                .Where(p => p.LinkedUserId == targetUser.Id)
                .ToListAsync(ct);
            foreach (var lp in linkedPlayers)
            {
                lp.PhotoUrl = processed.FinalDataUrl;
                lp.PublicPhoto = true;
            }
            await _db.SaveChangesAsync(ct);

            return Ok(new
            {
                success = true,
                avatarUrl = processed.FinalDataUrl,
                userId = targetUser.Id,
                syncedPlayers = linkedPlayers.Count,
                engine = processed.EngineUsed,
                message = "Đã tạo và đồng bộ FIFA Mini Face sang hồ sơ & thẻ cầu thủ của bạn!"
            });
        }
    }

    [HttpGet("player/{id:guid}")]
    [AllowAnonymous]
    [ResponseCache(Duration = 3600, Location = ResponseCacheLocation.Any)]
    public async Task<IActionResult> GetPlayerAvatar(Guid id, CancellationToken ct)
    {
        var player = await _db.Players
            .Include(p => p.LinkedUser)
            .AsNoTracking()
            .FirstOrDefaultAsync(p => p.Id == id, ct);

        if (player == null) return NotFound();

        var raw = player.PhotoUrl ?? player.LinkedUser?.AvatarUrl;
        var decoded = _miniFaceService.TryDecodeImageDataUrl(raw, maxBytes: 512 * 1024);
        if (!decoded.IsValid) return NotFound();

        Response.Headers["Cache-Control"] = "public, max-age=86400";
        return File(decoded.Bytes, decoded.ContentType);
    }
}
