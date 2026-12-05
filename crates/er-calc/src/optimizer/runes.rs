//! ← src/optimizer/runes.ts

pub const MAX_CHARACTER_LEVEL: f64 = 713.0;

/// @returns the number of runes needed to level up from the given level to the next one
pub fn get_level_up_cost(level: f64) -> f64 {
    let x = f64::max(0.0, (level + 81.0 - 92.0) * 0.02);
    ((x + 0.1) * (level + 81.0).powi(2) + 1.0).floor()
}

/// @param owned_level levels below this are already owned (e.g. when respeccing), so cost nothing
/// (TS default: the start level)
/// @returns an array where index n is the total number of runes needed to gain n levels starting
/// from the given level
pub fn get_cumulative_level_up_costs(
    start_level: f64,
    levels: usize,
    owned_level: Option<f64>,
) -> Vec<f64> {
    let owned_level = owned_level.unwrap_or(start_level);
    let mut costs = vec![0.0];
    for n in 1..=levels {
        let level = start_level + n as f64 - 1.0;
        let cost = if level < owned_level {
            0.0
        } else {
            get_level_up_cost(level)
        };
        costs.push(costs[n - 1] + cost);
    }
    costs
}
