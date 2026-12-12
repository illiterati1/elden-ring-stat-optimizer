//! No-respec leveling path: a walk from a start allocation to an end allocation where each
//! dimension only rises, taking at each step the block of points with the best average gain.

/// Largest single-dimension block tried at each step (besides jumps to stops).
pub(crate) const PATH_LOOKAHEAD: usize = 4;

/// Average gains within this of each other count as tied.
const TIE_EPSILON: f64 = 1e-12;

/// Walks from `start` to `end` one point per entry: `len = Σ(end[i] - start[i]) + 1`.
///
/// Each step tries raising one dimension by 1..=`PATH_LOOKAHEAD`, raising one dimension to any of
/// its `stops` beyond the lookahead, and raising every dimension to its next stop at once (when
/// that covers two or more). The move with the best `(evaluate(next) - evaluate(current)) /
/// points` wins; ties go to fewer points, then the lowest raised dimension. The winning block is
/// applied one point at a time, lowest dimension first.
pub(crate) fn find_no_respec_path(
    start: &[usize],
    end: &[usize],
    stops: &[Vec<usize>],
    evaluate: &mut dyn FnMut(&[usize]) -> f64,
) -> Vec<Vec<usize>> {
    debug_assert_eq!(start.len(), end.len());
    debug_assert!(start.iter().zip(end).all(|(s, e)| s <= e));
    let total: usize = start.iter().zip(end).map(|(s, e)| e - s).sum();
    let mut path = Vec::with_capacity(total + 1);
    let mut current = start.to_vec();
    path.push(current.clone());
    let stops_of = |i: usize| stops.get(i).map(Vec::as_slice).unwrap_or(&[]);

    while current != end {
        let current_value = evaluate(&current);
        // (target per dimension, points, lowest raised dimension, average gain)
        let mut best: Option<(Vec<usize>, usize, usize, f64)> = None;
        let mut consider = |next: Vec<usize>, first_dim: usize, best: &mut Option<_>| {
            let points: usize = next.iter().zip(&current).map(|(n, c)| n - c).sum();
            let gain = (evaluate(&next) - current_value) / points as f64;
            let better = match best {
                None => true,
                Some((_, best_points, best_dim, best_gain)) => {
                    if gain > *best_gain + TIE_EPSILON {
                        true
                    } else if gain < *best_gain - TIE_EPSILON {
                        false
                    } else {
                        (points, first_dim) < (*best_points, *best_dim)
                    }
                }
            };
            if better {
                *best = Some((next, points, first_dim, gain));
            }
        };

        for i in 0..current.len() {
            if current[i] >= end[i] {
                continue;
            }
            for k in 1..=PATH_LOOKAHEAD.min(end[i] - current[i]) {
                let mut next = current.clone();
                next[i] += k;
                consider(next, i, &mut best);
            }
            for &s in stops_of(i) {
                if current[i] + PATH_LOOKAHEAD < s && s <= end[i] {
                    let mut next = current.clone();
                    next[i] = s;
                    consider(next, i, &mut best);
                }
            }
        }

        let mut joint = current.clone();
        let mut covered = 0;
        let mut first_dim = usize::MAX;
        for i in 0..current.len() {
            let next_stop =
                stops_of(i).iter().copied().filter(|&s| current[i] < s && s <= end[i]).min();
            if let Some(s) = next_stop {
                joint[i] = s;
                covered += 1;
                first_dim = first_dim.min(i);
            }
        }
        if covered >= 2 {
            consider(joint, first_dim, &mut best);
        }

        let (target, ..) = best.expect("a dimension below its end always has a move");
        for i in 0..current.len() {
            while current[i] < target[i] {
                current[i] += 1;
                path.push(current.clone());
            }
        }
    }
    path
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
        let path = find_no_respec_path(&start, &end, &stops, &mut sqrt_sum(&w));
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
        let path = find_no_respec_path(&start, &end, &stops, &mut f);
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
        let path = find_no_respec_path(&[10, 10], &[16, 30], &stops, &mut f);
        assert_eq!(path[6], vec![16, 10]);
        assert_eq!(path.last().unwrap(), &vec![16, 30]);
    }

    #[test]
    fn joint_requirement_block() {
        let stops = vec![vec![14], vec![14]];
        let mut f =
            |x: &[usize]| if x[0] >= 14 && x[1] >= 14 { 50.0 + x[0] as f64 } else { 0.0 };
        let path = find_no_respec_path(&[10, 10], &[20, 20], &stops, &mut f);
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
        let path = find_no_respec_path(&[10, 10, 10], &[20, 20, 20], &stops, &mut f);
        assert_eq!(path[8], vec![14, 14, 10]);
    }

    /// An attack that doesn't scale: every move ties at zero gain, so single points go to the
    /// lowest dimension first.
    #[test]
    fn flat_value_walks_lowest_dimension_first() {
        let stops = vec![vec![], vec![]];
        let mut f = |_: &[usize]| 7.0;
        let path = find_no_respec_path(&[10, 10], &[12, 12], &stops, &mut f);
        let expected: Vec<Vec<usize>> =
            vec![vec![10, 10], vec![11, 10], vec![12, 10], vec![12, 11], vec![12, 12]];
        assert_eq!(path, expected);
    }

    #[test]
    fn no_dimensions() {
        let mut f = |_: &[usize]| 0.0;
        assert_eq!(find_no_respec_path(&[], &[], &[], &mut f), vec![Vec::<usize>::new()]);
    }
}
