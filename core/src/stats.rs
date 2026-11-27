//! Keep-or-revert maths, same rule as the reference loop: paired gain per case, bootstrap 95% range,
//! keep only if gain >= threshold and the low end is above zero. Threshold = 2 × noise of baseline repeats.

use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Paired {
    pub gain: f64,
    pub lo: f64,
    pub hi: f64,
    pub n: usize,
}

pub fn mean(v: &[f64]) -> f64 {
    if v.is_empty() { 0.0 } else { v.iter().sum::<f64>() / v.len() as f64 }
}

pub fn pstdev(v: &[f64]) -> f64 {
    let m = mean(v);
    (v.iter().map(|x| (x - m).powi(2)).sum::<f64>() / v.len().max(1) as f64).sqrt()
}

/// Per-case means of old and new setup; only cases present in both count.
pub fn paired(old: &BTreeMap<String, f64>, new: &BTreeMap<String, f64>, seed: u64) -> Paired {
    let gains: Vec<f64> = old.iter().filter_map(|(k, o)| new.get(k).map(|n| n - o)).collect();
    let mut rng = fastrand::Rng::with_seed(seed);
    let mut boots: Vec<f64> = (0..4000)
        .map(|_| mean(&(0..gains.len()).map(|_| gains[rng.usize(..gains.len().max(1))]).collect::<Vec<_>>()))
        .collect();
    boots.sort_by(|a, b| a.total_cmp(b));
    Paired { gain: mean(&gains), lo: boots[100], hi: boots[3899], n: gains.len() }
}

pub fn threshold(baseline_repeat_means: &[f64]) -> f64 {
    (2.0 * pstdev(baseline_repeat_means)).max(0.01)
}

pub fn keep(p: &Paired, threshold: f64) -> bool {
    p.gain >= threshold && p.lo > 0.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    fn m(v: &[(&str, f64)]) -> BTreeMap<String, f64> {
        v.iter().map(|(k, x)| (k.to_string(), *x)).collect()
    }

    #[test]
    fn mean_of_values() {
        assert!((mean(&[0.5, 1.0]) - 0.75).abs() < 1e-9);
    }

    #[test]
    fn clear_gain_has_range_above_zero() {
        let old = m(&[("a", 0.5), ("b", 0.4), ("c", 0.6), ("d", 0.5)]);
        let new = m(&[("a", 0.7), ("b", 0.6), ("c", 0.8), ("d", 0.7)]);
        let p = paired(&old, &new, 7);
        assert!((p.gain - 0.2).abs() < 1e-9);
        assert!(p.lo > 0.0 && p.hi >= p.gain);
    }

    #[test]
    fn mixed_change_range_crosses_zero() {
        let old = m(&[("a", 0.5), ("b", 0.5), ("c", 0.5), ("d", 0.5)]);
        let new = m(&[("a", 0.9), ("b", 0.1), ("c", 0.8), ("d", 0.2)]);
        let p = paired(&old, &new, 7);
        assert!(p.lo < 0.0 && p.hi > 0.0);
    }

    #[test]
    fn only_shared_cases_are_compared() {
        let old = m(&[("a", 0.5), ("b", 0.5)]);
        let new = m(&[("a", 0.6)]);
        assert_eq!(paired(&old, &new, 1).n, 1);
    }

    #[test]
    fn threshold_is_twice_noise_with_floor() {
        assert!((threshold(&[0.60, 0.62, 0.61]) - 2.0 * pstdev(&[0.60, 0.62, 0.61])).abs() < 1e-9);
        assert!((threshold(&[0.6, 0.6, 0.6]) - 0.01).abs() < 1e-9);
    }

    #[test]
    fn keep_needs_gain_over_threshold_and_range_above_zero() {
        assert!(keep(&Paired { gain: 0.05, lo: 0.01, hi: 0.09, n: 10 }, 0.02));
        assert!(!keep(&Paired { gain: 0.05, lo: -0.01, hi: 0.09, n: 10 }, 0.02));
        assert!(!keep(&Paired { gain: 0.01, lo: 0.005, hi: 0.02, n: 10 }, 0.02));
    }
}
