//! ← src/optimizer/limits.ts

use serde::{Deserialize, Serialize};

use super::runes::{get_cumulative_level_up_costs, MAX_CHARACTER_LEVEL};
use crate::js;

/// Conditions for when to stop leveling. Each is optional (None = disabled), and the most
/// restrictive enabled condition wins.
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    /// Maximum number of levels to gain
    #[serde(default, deserialize_with = "js::opt_number")]
    pub max_levels: Option<f64>,

    /// Minimum objective points (AR, damage, or spell scaling) gained per level
    #[serde(default, deserialize_with = "js::opt_number")]
    pub min_gain_per_level: Option<f64>,

    /// Minimum gain per level as a percentage of the current objective value
    #[serde(default, deserialize_with = "js::opt_number")]
    pub min_relative_gain_per_level: Option<f64>,

    /// Maximum total runes to spend
    #[serde(default, deserialize_with = "js::opt_number")]
    pub rune_budget: Option<f64>,

    /// Stop once the objective reaches this value
    #[serde(default, deserialize_with = "js::opt_number")]
    pub target_value: Option<f64>,

    /// Stop once the potential reaches this percentage: 0% is the value at the weapon's
    /// requirements (or the class's base), 100% the value with 99 in each damage stat
    #[serde(default, deserialize_with = "js::opt_number")]
    pub target_potential: Option<f64>,

    /// Stop once the potential left to gain, divided by the levels it takes to gain it, falls
    /// below this percentage per level
    #[serde(default, deserialize_with = "js::opt_number")]
    pub min_potential_per_remaining_level: Option<f64>,
}

/// The objective's values at 0% and 100% potential
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
pub struct PotentialRange {
    #[serde(deserialize_with = "js::number")]
    pub min: f64,
    #[serde(deserialize_with = "js::number")]
    pub max: f64,
}

/// Why leveling stopped ("assumed": stats assumed, see BuildRequest fixedAttributes)
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LimitReason {
    MaxLevels,
    MinGainPerLevel,
    MinRelativeGainPerLevel,
    RuneBudget,
    TargetValue,
    TargetPotential,
    MinPotentialPerRemainingLevel,
    MaxedOut,
    Assumed,
}

/// How many levels to gain, what they cost, and why leveling stopped there
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct LimitResult {
    pub levels: usize,
    pub runes: f64,
    pub reason: LimitReason,
}

const EPSILON: f64 = 1e-9;

/// @returns the indices of the points on the upper convex hull of (xs[i], ys[i]) for i < count,
/// in increasing order. xs must be strictly increasing.
fn get_upper_hull(xs: &[f64], ys: &[f64], count: usize) -> Vec<usize> {
    let mut hull: Vec<usize> = Vec::new();
    for i in 0..count {
        while hull.len() >= 2 {
            let a = hull[hull.len() - 2];
            let b = hull[hull.len() - 1];
            // Drop b if it's on or below the line from a to i
            if (ys[b] - ys[a]) * (xs[i] - xs[a]) <= (ys[i] - ys[a]) * (xs[b] - xs[a]) + EPSILON {
                hull.pop();
            } else {
                break;
            }
        }
        hull.push(i);
    }
    hull
}

/// Walk along the upper hull and return the start of the first segment that isn't accepted
fn find_stop(
    xs: &[f64],
    ys: &[f64],
    count: usize,
    accept: impl Fn(usize, usize) -> Option<LimitReason>,
) -> Option<(usize, LimitReason)> {
    let hull = get_upper_hull(xs, ys, count);
    hull.windows(2)
        .find_map(|pair| accept(pair[0], pair[1]).map(|reason| (pair[0], reason)))
}

/// Decide how many levels to gain given the best objective value achievable with each number of
/// levels.
///
/// Limits are evaluated against the upper concave hull of the value curve rather than level by
/// level, so a weapon requirement that takes several levels to reach (and then pays off) is judged
/// by the average gain over those levels instead of being cut off before the payoff.
///
/// @param values best objective value achievable with at most n levels, for each n
/// (non-decreasing, not empty)
/// @param owned_level levels below this are already owned, so cost no runes (TS default: the start
/// level)
/// @param potential_range the values at 0% and 100% potential, for the potential limits (which
/// don't apply without it)
pub fn apply_limits(
    values: &[f64],
    start_level: f64,
    limits: &Limits,
    owned_level: Option<f64>,
    potential_range: Option<&PotentialRange>,
) -> LimitResult {
    let last = values.len() - 1;

    let mut stop = f64::max(
        0.0,
        f64::min(last as f64, MAX_CHARACTER_LEVEL - start_level),
    ) as usize;
    let mut reason = LimitReason::MaxedOut;
    if let Some(max_levels) = limits.max_levels {
        if max_levels < stop as f64 {
            stop = f64::max(0.0, max_levels.floor()) as usize;
            reason = LimitReason::MaxLevels;
        }
    }

    let runes = get_cumulative_level_up_costs(start_level, last, owned_level);

    // The value of 1% potential, if the potential limits apply
    let potential_percent = potential_range
        .filter(|range| range.max - range.min > EPSILON)
        .map(|range| (range.max - range.min) / 100.0);
    let target_potential = potential_percent.and(limits.target_potential);
    let min_potential_per_remaining_level =
        potential_percent.and(limits.min_potential_per_remaining_level);

    if let Some(rune_budget) = limits.rune_budget {
        let mut affordable = stop;
        while affordable > 0 && runes[affordable] > rune_budget {
            affordable -= 1;
        }
        if affordable < stop {
            stop = affordable;
            reason = LimitReason::RuneBudget;
        }
    }

    if let Some(target_value) = limits.target_value {
        let reached = values
            .iter()
            .position(|&value| value >= target_value - EPSILON);
        if let Some(reached) = reached.filter(|&reached| reached < stop) {
            stop = reached;
            reason = LimitReason::TargetValue;
        }
    }

    if let (Some(target_potential), Some(range), Some(percent)) =
        (target_potential, potential_range, potential_percent)
    {
        let target = range.min + target_potential * percent;
        let reached = values.iter().position(|&value| value >= target - EPSILON);
        if let Some(reached) = reached.filter(|&reached| reached < stop) {
            stop = reached;
            reason = LimitReason::TargetPotential;
        }
    }

    let count = stop + 1;
    let levels: Vec<f64> = (0..values.len()).map(|n| n as f64).collect();
    let mut candidates: Vec<Option<(usize, LimitReason)>> = Vec::new();

    if let (Some(minimum), Some(percent)) = (min_potential_per_remaining_level, potential_percent) {
        // The remaining potential per level is the slope from a point to where the value maxes
        // out. Along the upper hull that only falls, so the first hull point where it's below the
        // minimum is where to stop (between hull points, the raw curve's dips and jumps would make
        // it go up and down).
        let maxed_out = values
            .iter()
            .position(|&value| value >= values[last] - EPSILON)
            .map_or(-1.0, |n| n as f64);
        let hull = get_upper_hull(&levels, values, values.len());
        let stop_at = hull.into_iter().find(|&n| {
            n < count
                && (n as f64) < maxed_out
                && (values[last] - values[n]) / (maxed_out - n as f64) / percent < minimum
        });
        if let Some(stop_at) = stop_at {
            candidates.push(Some((stop_at, LimitReason::MinPotentialPerRemainingLevel)));
        }
    }

    let min_gain_per_level = limits.min_gain_per_level;
    let min_relative_gain_per_level = limits.min_relative_gain_per_level;
    if min_gain_per_level.is_some() || min_relative_gain_per_level.is_some() {
        candidates.push(find_stop(&levels, values, count, |p, q| {
            let gain_per_level = (values[q] - values[p]) / (q - p) as f64;
            if min_gain_per_level.is_some_and(|minimum| gain_per_level < minimum) {
                return Some(LimitReason::MinGainPerLevel);
            }
            if min_relative_gain_per_level.is_some_and(|minimum| {
                values[p] > 0.0 && (100.0 * gain_per_level) / values[p] < minimum
            }) {
                return Some(LimitReason::MinRelativeGainPerLevel);
            }
            None
        }));
    }

    for (candidate_stop, candidate_reason) in candidates.into_iter().flatten() {
        if candidate_stop < stop {
            stop = candidate_stop;
            reason = candidate_reason;
        }
    }

    // Don't spend levels that don't increase the value
    while stop > 0 && values[stop - 1] >= values[stop] - EPSILON {
        stop -= 1;
    }

    // If nothing more can be gained, that's the reason to stop, whichever limit was reached first
    if values[stop] >= values[last] - EPSILON {
        reason = LimitReason::MaxedOut;
    }

    LimitResult {
        levels: stop,
        runes: runes[stop],
        reason,
    }
}
