namespace AloBall.Web.Models;

/// <summary>
/// Unified personal schedule row merging all upcoming team sessions, matches,
/// and accepted pickup ("đá ké") listings across multiple clubs, with automatic
/// time-overlap conflict detection for multi-team players.
/// </summary>
public sealed class PersonalScheduleItemDto
{
    public DateTime StartAt { get; set; }
    public string SourceType { get; set; } = "CLB"; // "Điểm danh CLB" | "Trận đấu CLB" | "Kèo đá ké"
    public string BadgeTone { get; set; } = "success"; // success | primary | warning
    public string TeamName { get; set; } = string.Empty;
    public string Title { get; set; } = string.Empty;
    public string Location { get; set; } = string.Empty;
    public string TargetUrl { get; set; } = "#";
    public bool HasConflict { get; set; }
    public string? ConflictNote { get; set; }

    public static int DetectConflicts(IList<PersonalScheduleItemDto> orderedItems, int overlapWindowMinutes = 120)
    {
        int conflictCount = 0;
        for (int i = 0; i < orderedItems.Count; i++)
        {
            for (int j = i + 1; j < orderedItems.Count; j++)
            {
                var diffMinutes = Math.Abs((orderedItems[j].StartAt - orderedItems[i].StartAt).TotalMinutes);
                if (diffMinutes >= overlapWindowMinutes) continue;

                // Flag conflict when two events from different teams or sources overlap within 2 hours
                if (!string.Equals(orderedItems[i].TeamName, orderedItems[j].TeamName, StringComparison.OrdinalIgnoreCase) ||
                    !string.Equals(orderedItems[i].SourceType, orderedItems[j].SourceType, StringComparison.OrdinalIgnoreCase))
                {
                    if (!orderedItems[i].HasConflict)
                    {
                        orderedItems[i].HasConflict = true;
                        orderedItems[i].ConflictNote = $"Trùng khung giờ với {orderedItems[j].TeamName} ({orderedItems[j].StartAt:HH:mm})";
                        conflictCount++;
                    }
                    if (!orderedItems[j].HasConflict)
                    {
                        orderedItems[j].HasConflict = true;
                        orderedItems[j].ConflictNote = $"Trùng khung giờ với {orderedItems[i].TeamName} ({orderedItems[i].StartAt:HH:mm})";
                        conflictCount++;
                    }
                }
            }
        }
        return conflictCount;
    }

    public static DateTime CombineDateAndTimeSlot(DateTime playDate, string? timeSlot)
    {
        var baseDate = playDate.Date;
        if (!string.IsNullOrWhiteSpace(timeSlot))
        {
            var token = timeSlot.Split(['-', '–', ' '], StringSplitOptions.RemoveEmptyEntries).FirstOrDefault();
            if (!string.IsNullOrWhiteSpace(token) && TimeSpan.TryParse(token, out var ts))
            {
                return baseDate.Add(ts);
            }
        }
        return baseDate.AddHours(19);
    }
}
