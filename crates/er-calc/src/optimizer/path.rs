//! No-respec leveling path: a walk from a start allocation to an end allocation where each
//! dimension only rises, taking at each step the block of points with the best average gain.

/// Largest single-dimension block tried at each step (besides jumps to stops).
const PATH_LOOKAHEAD: usize = 4;

/// Average gains within this of each other count as tied.
const TIE_EPSILON: f64 = 1e-12;

/// The last stretch of a curve whose optimal allocations are nested (each is the one before
/// plus one point) through the end: once the walk is on it, following it is exactly optimal
pub(crate) struct FinalRun<'a> {
    /// The path index of `points[0]` (its points above the start)
    pub from: usize,
    pub points: &'a [Vec<usize>],
    pub values: &'a [f64],
}

/// Walks from `start` to `end` one point per entry: `len = Σ(end[i] - start[i]) + 1`.
///
/// Each step tries raising one dimension by 1..=`PATH_LOOKAHEAD`, raising one dimension to any of
/// its `stops` beyond the lookahead, and raising every dimension to its next stop at once (when
/// that covers two or more). The move with the best `(evaluate(next) - evaluate(current)) /
/// points` wins; ties go to fewer points, then the lowest raised dimension. The winning block is
/// applied one point at a time, lowest dimension first. Once the walk reaches a point of `run`,
/// it takes the rest of the run as is, with the run's values.
///
/// @returns the points and each one's value, taken from the search's evaluations: a block's inner
/// points are only evaluated again if the step didn't score them
pub(crate) fn find_no_respec_path(
    start: &[usize],
    end: &[usize],
    stops: &[Vec<usize>],
    run: Option<&FinalRun>,
    evaluate: &mut dyn FnMut(&[usize]) -> f64,
) -> (Vec<Vec<usize>>, Vec<f64>) {
    debug_assert_eq!(start.len(), end.len());
    debug_assert!(run.is_none_or(|run| run.points.last().is_some_and(|last| last == end)
        && run.points.len() == run.values.len()));
    debug_assert!(start.iter().zip(end).all(|(s, e)| s <= e));
    let dimensions = start.len();
    let total: usize = start.iter().zip(end).map(|(s, e)| e - s).sum();
    let mut path = Vec::with_capacity(total + 1);
    let mut values = Vec::with_capacity(total + 1);
    let mut current = start.to_vec();
    let mut current_value = evaluate(&current);
    path.push(current.clone());
    values.push(current_value);
    let stops_of = |i: usize| stops.get(i).map(Vec::as_slice).unwrap_or(&[]);

    // The candidate being scored, and the best one so far
    let mut next = current.clone();
    let mut target = current.clone();
    // lookahead_values[i * (PATH_LOOKAHEAD + 1) + k] is the value of raising dimension i by k
    let mut lookahead_values = vec![f64::NAN; dimensions * (PATH_LOOKAHEAD + 1)];

    while current != end {
        if let Some(run) = run {
            let n = path.len() - 1;
            if n >= run.from && run.points[n - run.from] == current {
                let rest = n - run.from + 1;
                path.extend(run.points[rest..].iter().cloned());
                values.extend_from_slice(&run.values[rest..]);
                break;
            }
        }
        // (points, lowest raised dimension, average gain, target's value) of the best move
        let mut best: Option<(usize, usize, f64, f64)> = None;
        let mut consider = |next: &[usize], first_dim: usize, target: &mut Vec<usize>| -> f64 {
            let points: usize = next.iter().zip(&current).map(|(n, c)| n - c).sum();
            let value = evaluate(next);
            let gain = (value - current_value) / points as f64;
            let better = match best {
                None => true,
                Some((best_points, best_dim, best_gain, _)) => {
                    if gain > best_gain + TIE_EPSILON {
                        true
                    } else if gain < best_gain - TIE_EPSILON {
                        false
                    } else {
                        (points, first_dim) < (best_points, best_dim)
                    }
                }
            };
            if better {
                best = Some((points, first_dim, gain, value));
                target.copy_from_slice(next);
            }
            value
        };

        for i in 0..dimensions {
            if current[i] >= end[i] {
                continue;
            }
            for k in 1..=PATH_LOOKAHEAD.min(end[i] - current[i]) {
                next[i] = current[i] + k;
                lookahead_values[i * (PATH_LOOKAHEAD + 1) + k] = consider(&next, i, &mut target);
            }
            for &s in stops_of(i) {
                if current[i] + PATH_LOOKAHEAD < s && s <= end[i] {
                    next[i] = s;
                    consider(&next, i, &mut target);
                }
            }
            next[i] = current[i];
        }

        let mut covered = 0;
        let mut first_dim = usize::MAX;
        for i in 0..dimensions {
            let next_stop =
                stops_of(i).iter().copied().filter(|&s| current[i] < s && s <= end[i]).min();
            if let Some(s) = next_stop {
                next[i] = s;
                covered += 1;
                first_dim = first_dim.min(i);
            }
        }
        if covered >= 2 {
            consider(&next, first_dim, &mut target);
        }
        next.copy_from_slice(&current);

        let (.., target_value) = best.expect("a dimension below its end always has a move");
        // Points inside the block: while only its first dimension has risen, within the
        // lookahead, the step already scored them
        let block_end = path.len() + target.iter().zip(&current).map(|(t, c)| t - c).sum::<usize>();
        let mut first_raised: Option<(usize, usize)> = None;
        let mut single = true;
        for i in 0..dimensions {
            while current[i] < target[i] {
                current[i] += 1;
                match first_raised {
                    None => first_raised = Some((i, 1)),
                    Some((dim, k)) if dim == i => first_raised = Some((dim, k + 1)),
                    Some(_) => single = false,
                }
                let value = if path.len() + 1 == block_end {
                    target_value
                } else {
                    match first_raised {
                        Some((dim, k)) if single && k <= PATH_LOOKAHEAD => {
                            lookahead_values[dim * (PATH_LOOKAHEAD + 1) + k]
                        }
                        _ => evaluate(&current),
                    }
                };
                path.push(current.clone());
                values.push(value);
            }
        }
        current_value = target_value;
        next.copy_from_slice(&current);
    }
    (path, values)
}

/// Forward walks whose levels fall this far below the curve's optimum in total (Σ of each
/// level's shortfall as a fraction of its optimum) also try the reverse walk and splice the two.
/// A total, not the worst level: a small lag over many levels (Occult Shotel keeping Dex 20
/// through Arc 60-80, 0.05% a level for 20 levels) costs as much as a short cliff
const SPLICE_GATE: f64 = 0.005;

/// The forward walk, and if its levels' total shortfall below `optimum` (the curve's value per
/// path index) is `SPLICE_GATE` or more, the best splice of it with the reverse walk: between
/// each two indices where the walks are at the same point, the stretch with the larger
/// Σ value / optimum
pub(crate) fn find_spliced_path(
    start: &[usize],
    end: &[usize],
    stops: &[Vec<usize>],
    run: Option<&FinalRun>,
    optimum: &[f64],
    evaluate: &mut dyn FnMut(&[usize]) -> f64,
) -> (Vec<Vec<usize>>, Vec<f64>) {
    let forward = find_no_respec_path(start, end, stops, run, evaluate);
    let shortfall: f64 = forward
        .1
        .iter()
        .zip(optimum)
        .map(|(&v, &o)| if o > 0.0 { (o - v) / o } else { 0.0 })
        .sum();
    if shortfall < SPLICE_GATE {
        return forward;
    }
    let backward = find_no_respec_path_reverse(start, end, stops, evaluate);
    splice(forward, backward, optimum)
}

/// Between each two indices where the tracks meet (the start and end always do), takes the
/// stretch with the larger Σ value / optimum; ties keep `forward`
fn splice(
    forward: (Vec<Vec<usize>>, Vec<f64>),
    backward: (Vec<Vec<usize>>, Vec<f64>),
    optimum: &[f64],
) -> (Vec<Vec<usize>>, Vec<f64>) {
    let (mut points, mut values) = forward;
    let (back_points, back_values) = backward;
    debug_assert_eq!(points.len(), back_points.len());
    let score = |values: &[f64], range: std::ops::Range<usize>| -> f64 {
        range
            .map(|j| match optimum.get(j) {
                Some(&o) if o > 0.0 => values[j] / o,
                _ => 0.0,
            })
            .sum()
    };
    let mut meet = 0;
    for k in 1..points.len() {
        if points[k] != back_points[k] {
            continue;
        }
        let inner = meet + 1..k;
        if score(&back_values, inner.clone()) > score(&values, inner.clone()) + TIE_EPSILON {
            points[inner.clone()].clone_from_slice(&back_points[inner.clone()]);
            values[inner.clone()].copy_from_slice(&back_values[inner]);
        }
        meet = k;
    }
    (points, values)
}

/// The forward walk built backwards: from `end`, repeatedly drops the block with the smallest
/// loss per point (one dimension by 1..=`PATH_LOOKAHEAD`, one dimension to just below a stop or
/// to its start, or every dimension with a stop to just below it), then reverses. Ties go to
/// fewer points, then the highest dimension. It meets requirements late where the forward walk
/// meets them early, so the two miss different optima.
pub(crate) fn find_no_respec_path_reverse(
    start: &[usize],
    end: &[usize],
    stops: &[Vec<usize>],
    evaluate: &mut dyn FnMut(&[usize]) -> f64,
) -> (Vec<Vec<usize>>, Vec<f64>) {
    debug_assert_eq!(start.len(), end.len());
    debug_assert!(start.iter().zip(end).all(|(s, e)| s <= e));
    let dimensions = start.len();
    let total: usize = start.iter().zip(end).map(|(s, e)| e - s).sum();
    let mut path = Vec::with_capacity(total + 1);
    let mut values = Vec::with_capacity(total + 1);
    let mut current = end.to_vec();
    let mut current_value = evaluate(&current);
    path.push(current.clone());
    values.push(current_value);
    let stops_of = |i: usize| stops.get(i).map(Vec::as_slice).unwrap_or(&[]);
    let mut next = current.clone();
    let mut target = current.clone();
    // lookahead_values[i * (PATH_LOOKAHEAD + 1) + k] is the value of lowering dimension i by k
    let mut lookahead_values = vec![f64::NAN; dimensions * (PATH_LOOKAHEAD + 1)];

    while current != start {
        // (points, highest lowered dimension, loss per point, target's value) of the best move
        let mut best: Option<(usize, usize, f64, f64)> = None;
        let mut consider = |next: &[usize], dim: usize, target: &mut Vec<usize>| -> f64 {
            let points: usize = current.iter().zip(next).map(|(c, n)| c - n).sum();
            let value = evaluate(next);
            let loss = (current_value - value) / points as f64;
            let better = match best {
                None => true,
                Some((best_points, best_dim, best_loss, _)) => {
                    if loss < best_loss - TIE_EPSILON {
                        true
                    } else if loss > best_loss + TIE_EPSILON {
                        false
                    } else {
                        (points, std::cmp::Reverse(dim)) < (best_points, std::cmp::Reverse(best_dim))
                    }
                }
            };
            if better {
                best = Some((points, dim, loss, value));
                target.copy_from_slice(next);
            }
            value
        };
        for i in 0..dimensions {
            if current[i] <= start[i] {
                continue;
            }
            let room = current[i] - start[i];
            for k in 1..=PATH_LOOKAHEAD.min(room) {
                next[i] = current[i] - k;
                lookahead_values[i * (PATH_LOOKAHEAD + 1) + k] = consider(&next, i, &mut target);
            }
            let mut targets: Vec<usize> = stops_of(i)
                .iter()
                .filter(|&&s| s > start[i] && s <= current[i])
                .map(|&s| s - 1)
                .chain(Some(start[i]))
                .filter(|&t| current[i] - t > PATH_LOOKAHEAD)
                .collect();
            targets.dedup();
            for t in targets {
                next[i] = t;
                consider(&next, i, &mut target);
            }
            next[i] = current[i];
        }
        let mut covered = 0;
        let mut last_dim = 0;
        for i in 0..dimensions {
            let below = stops_of(i).iter().copied().filter(|&s| s > start[i] && s <= current[i]).max();
            if let Some(s) = below {
                next[i] = s - 1;
                covered += 1;
                last_dim = i;
            }
        }
        if covered >= 2 {
            consider(&next, last_dim, &mut target);
        }
        next.copy_from_slice(&current);

        let (.., target_value) = best.expect("a dimension above its start always has a move");
        // Points inside the block: while only its first dimension has dropped, within the
        // lookahead, the step already scored them
        let block_end = path.len() + current.iter().zip(&target).map(|(c, t)| c - t).sum::<usize>();
        let mut first_lowered: Option<(usize, usize)> = None;
        let mut single = true;
        for i in (0..dimensions).rev() {
            while current[i] > target[i] {
                current[i] -= 1;
                match first_lowered {
                    None => first_lowered = Some((i, 1)),
                    Some((dim, k)) if dim == i => first_lowered = Some((dim, k + 1)),
                    Some(_) => single = false,
                }
                let value = if path.len() + 1 == block_end {
                    target_value
                } else {
                    match first_lowered {
                        Some((dim, k)) if single && k <= PATH_LOOKAHEAD => {
                            lookahead_values[dim * (PATH_LOOKAHEAD + 1) + k]
                        }
                        _ => evaluate(&current),
                    }
                };
                path.push(current.clone());
                values.push(value);
            }
        }
        current_value = target_value;
        next.copy_from_slice(&current);
    }
    path.reverse();
    values.reverse();
    (path, values)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sqrt_sum(w: &[f64]) -> impl FnMut(&[usize]) -> f64 + '_ {
        move |x: &[usize]| x.iter().zip(w).map(|(&v, &wi)| wi * (v as f64).sqrt()).sum()
    }

    #[test]
    fn path_steps_one_point_at_a_time() {
        let w = [3.0, 2.0, 1.0];
        let start = [10, 10, 10];
        let end = [20, 15, 12];
        let stops = vec![vec![], vec![], vec![]];
        let path = find_no_respec_path(&start, &end, &stops, None, &mut sqrt_sum(&w)).0;
        assert_eq!(path[0], start);
        assert_eq!(path.last().unwrap(), &end);
        assert_eq!(path.len(), 18);
        for pair in path.windows(2) {
            let diffs: Vec<i64> =
                pair[0].iter().zip(&pair[1]).map(|(&a, &b)| b as i64 - a as i64).collect();
            assert_eq!(diffs.iter().filter(|&&d| d == 1).count(), 1, "{pair:?}");
            assert_eq!(diffs.iter().filter(|&&d| d != 0).count(), 1, "{pair:?}");
        }
    }

    #[test]
    fn concave_separable_matches_brute_force() {
        let w = [3.0, 2.0];
        let start = [10, 10];
        let end = [20, 20];
        let stops = vec![vec![], vec![]];
        let mut f = sqrt_sum(&w);
        let path = find_no_respec_path(&start, &end, &stops, None, &mut f).0;
        assert_eq!(path.len(), 21);
        for (n, point) in path.iter().enumerate() {
            let mut best = f64::NEG_INFINITY;
            for a in start[0]..=end[0] {
                for b in start[1]..=end[1] {
                    if (a - start[0]) + (b - start[1]) == n {
                        best = best.max(f(&[a, b]));
                    }
                }
            }
            assert!((f(point) - best).abs() < 1e-9, "n={n}: {point:?} {} vs {best}", f(point));
        }
    }

    #[test]
    fn requirement_block_is_taken() {
        let stops = vec![vec![16], vec![]];
        let mut f = |x: &[usize]| if x[0] < 16 { 0.0 } else { 100.0 + x[1] as f64 };
        let path = find_no_respec_path(&[10, 10], &[16, 30], &stops, None, &mut f).0;
        assert_eq!(path[6], vec![16, 10]);
        assert_eq!(path.last().unwrap(), &vec![16, 30]);
    }

    #[test]
    fn joint_requirement_block() {
        let stops = vec![vec![14], vec![14]];
        let mut f =
            |x: &[usize]| if x[0] >= 14 && x[1] >= 14 { 50.0 + x[0] as f64 } else { 0.0 };
        let path = find_no_respec_path(&[10, 10], &[20, 20], &stops, None, &mut f).0;
        assert_eq!(path[8], vec![14, 14]);
        assert_eq!(path.last().unwrap(), &vec![20, 20]);
    }

    /// In `joint_requirement_block` the tie-break alone walks to `[14, 14]` by step 8. Here a
    /// third dimension gains a little per point, so without the joint block the walk would spend
    /// all of it first: raising dimension 0 or 1 alone gains nothing.
    #[test]
    fn joint_block_beats_small_single_gains() {
        let stops = vec![vec![14], vec![14], vec![]];
        let mut f = |x: &[usize]| {
            let base = 0.1 * x[2] as f64;
            if x[0] >= 14 && x[1] >= 14 { base + 50.0 + x[0] as f64 } else { base }
        };
        let path = find_no_respec_path(&[10, 10, 10], &[20, 20, 20], &stops, None, &mut f).0;
        assert_eq!(path[8], vec![14, 14, 10]);
    }

    /// An attack that doesn't scale: every move ties at zero gain, so single points go to the
    /// lowest dimension first.
    #[test]
    fn flat_value_walks_lowest_dimension_first() {
        let stops = vec![vec![], vec![]];
        let mut f = |_: &[usize]| 7.0;
        let path = find_no_respec_path(&[10, 10], &[12, 12], &stops, None, &mut f).0;
        let expected: Vec<Vec<usize>> =
            vec![vec![10, 10], vec![11, 10], vec![12, 10], vec![12, 11], vec![12, 12]];
        assert_eq!(path, expected);
    }

    #[test]
    fn no_dimensions() {
        let mut f = |_: &[usize]| 0.0;
        assert_eq!(find_no_respec_path(&[], &[], &[], None, &mut f), (vec![Vec::<usize>::new()], vec![0.0]));
    }

    /// The values are each point's, scored by the search itself: the start once, each step's
    /// candidates, and only the block points no candidate covered (here [15, 10], inside the jump
    /// to the requirement stop), with no pass over the path afterwards
    #[test]
    fn values_come_from_the_search() {
        let stops = vec![vec![16], vec![]];
        let f = |x: &[usize]| if x[0] < 16 { 0.0 } else { 100.0 + x[1] as f64 };
        let mut calls = 0;
        let mut counted = |x: &[usize]| {
            calls += 1;
            f(x)
        };
        let (path, values) = find_no_respec_path(&[10, 10], &[16, 30], &stops, None, &mut counted);
        assert_eq!(path.len(), values.len());
        for (point, value) in path.iter().zip(&values) {
            assert_eq!(*value, f(point), "{point:?}");
        }
        // start 1; first step 4 + 1 (jump) + 4 candidates, then [15, 10]; then dimension 1
        // from 10 to 30 one point a step: 4 candidates for 17 steps, then 3, 2, 1
        assert_eq!(calls, 1 + 9 + 1 + 4 * 17 + 3 + 2 + 1);
    }

    /// Once the walk reaches the run, the rest is the run's points and values, with no more
    /// evaluations; a run it never reaches changes nothing
    #[test]
    fn final_run_is_followed_once_reached() {
        let stops = vec![vec![], vec![]];
        let mut calls = 0;
        let mut f = |_: &[usize]| {
            calls += 1;
            7.0
        };
        let points = vec![vec![11, 10], vec![11, 11], vec![12, 11], vec![12, 12]];
        let run = FinalRun { from: 1, points: &points, values: &[7.0, 8.0, 9.0, 10.0] };
        let (path, values) = find_no_respec_path(&[10, 10], &[12, 12], &stops, Some(&run), &mut f);
        assert_eq!(path, [vec![10, 10], vec![11, 10], vec![11, 11], vec![12, 11], vec![12, 12]]);
        assert_eq!(values, [7.0, 7.0, 8.0, 9.0, 10.0]);
        // the start, then the first step's 2 + 2 candidates
        assert_eq!(calls, 5);

        let mut f = |_: &[usize]| 7.0;
        let points = vec![vec![10, 11], vec![10, 12], vec![11, 12], vec![12, 12]];
        let missed = FinalRun { from: 1, points: &points, values: &[0.0; 4] };
        let with = find_no_respec_path(&[10, 10], &[12, 12], &stops, Some(&missed), &mut f);
        let without = find_no_respec_path(&[10, 10], &[12, 12], &stops, None, &mut f);
        assert_eq!(with, without);
    }

    #[test]
    fn reverse_steps_one_point_at_a_time_with_true_values() {
        let w = [3.0, 2.0, 1.0];
        let stops = vec![vec![14], vec![], vec![11]];
        let (path, values) =
            find_no_respec_path_reverse(&[10, 10, 10], &[20, 15, 12], &stops, &mut sqrt_sum(&w));
        assert_eq!(path[0], [10, 10, 10]);
        assert_eq!(path.last().unwrap(), &[20, 15, 12]);
        assert_eq!(path.len(), 18);
        for pair in path.windows(2) {
            let diffs: Vec<usize> = pair[0].iter().zip(&pair[1]).map(|(&a, &b)| b - a).collect();
            assert_eq!(diffs.iter().sum::<usize>(), 1, "{pair:?}");
        }
        let mut f = sqrt_sum(&w);
        for (point, value) in path.iter().zip(&values) {
            assert_eq!(*value, f(point), "{point:?}");
        }
    }

    #[test]
    fn reverse_requirement_block_is_taken() {
        let stops = vec![vec![16], vec![]];
        let mut f = |x: &[usize]| if x[0] < 16 { 0.0 } else { 100.0 + x[1] as f64 };
        let path = find_no_respec_path_reverse(&[10, 10], &[16, 30], &stops, &mut f).0;
        assert_eq!(path[6], vec![16, 10]);
    }

    /// Between meets the stretch with the larger Σ value / optimum wins; ties keep forward
    #[test]
    fn splice_picks_each_stretch() {
        let p = |a: usize, b: usize| vec![a, b];
        let forward = (
            vec![p(0, 0), p(1, 0), p(1, 1), p(2, 1), p(2, 2)],
            vec![0.0, 5.0, 6.0, 9.0, 10.0],
        );
        let backward = (
            vec![p(0, 0), p(0, 1), p(1, 1), p(1, 2), p(2, 2)],
            vec![0.0, 4.0, 6.0, 9.5, 10.0],
        );
        let optimum = [1.0, 5.0, 6.0, 10.0, 10.0];
        let (points, values) = splice(forward, backward, &optimum);
        assert_eq!(points, [p(0, 0), p(1, 0), p(1, 1), p(1, 2), p(2, 2)]);
        assert_eq!(values, [0.0, 5.0, 6.0, 9.5, 10.0]);

        let tied = (vec![p(0, 0), p(0, 1), p(1, 1)], vec![0.0, 5.0, 6.0]);
        let forward = (vec![p(0, 0), p(1, 0), p(1, 1)], vec![0.0, 5.0, 6.0]);
        assert_eq!(splice(forward.clone(), tied, &optimum), forward);
    }

    /// Dimension 1 gains nothing for 3 points, then 3 a point: the forward walk spends
    /// dimension 0 first (far below the optimum in total), the reverse walk dimension 1, and
    /// with only the start and end in common the reverse track wins whole. A forward walk at the
    /// optimum skips the reverse walk.
    #[test]
    fn gate_runs_the_reverse_walk_only_when_far_off() {
        let stops = vec![vec![], vec![]];
        let f = |x: &[usize]| (x[0] - 10) as f64 + 3.0 * x[1].saturating_sub(13) as f64;
        let (start, end) = ([10, 10], [20, 20]);
        let optimum: Vec<f64> = (0..=20)
            .map(|n: usize| {
                (0..=n.min(10)).filter(|b| n - b <= 10).map(|b| f(&[10 + n - b, 10 + b])).fold(0.0, f64::max)
            })
            .collect();
        let backward = find_no_respec_path_reverse(&start, &end, &stops, &mut |x: &[usize]| f(x));
        assert_eq!(backward.0[10], [10, 20]);
        let spliced = find_spliced_path(&start, &end, &stops, None, &optimum, &mut |x: &[usize]| f(x));
        assert_eq!(spliced, backward);

        let forward = find_no_respec_path(&start, &end, &stops, None, &mut |x: &[usize]| f(x));
        let mut calls = 0;
        let spliced = find_spliced_path(&start, &end, &stops, None, &forward.1, &mut |x: &[usize]| {
            calls += 1;
            f(x)
        });
        assert_eq!(spliced, forward);
        let mut forward_calls = 0;
        find_no_respec_path(&start, &end, &stops, None, &mut |x: &[usize]| {
            forward_calls += 1;
            f(x)
        });
        assert_eq!(calls, forward_calls);
    }
}
