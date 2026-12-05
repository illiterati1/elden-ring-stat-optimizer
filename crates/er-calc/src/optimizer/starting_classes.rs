//! ← src/optimizer/startingClasses.ts

use serde::{Deserialize, Serialize};

use crate::attributes::Attribute;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Stat {
    Vig,
    Min,
    End,
    Str,
    Dex,
    Int,
    Fai,
    Arc,
}

pub const ALL_STATS: [Stat; 8] = [
    Stat::Vig,
    Stat::Min,
    Stat::End,
    Stat::Str,
    Stat::Dex,
    Stat::Int,
    Stat::Fai,
    Stat::Arc,
];

impl From<Attribute> for Stat {
    fn from(attribute: Attribute) -> Stat {
        match attribute {
            Attribute::Str => Stat::Str,
            Attribute::Dex => Stat::Dex,
            Attribute::Int => Stat::Int,
            Attribute::Fai => Stat::Fai,
            Attribute::Arc => Stat::Arc,
        }
    }
}

/// A character's stats, all eight (`Record<Stat, number>`)
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
pub struct Stats {
    pub vig: f64,
    pub min: f64,
    pub end: f64,
    pub str: f64,
    pub dex: f64,
    pub int: f64,
    pub fai: f64,
    pub arc: f64,
}

impl Stats {
    pub fn get(&self, stat: Stat) -> f64 {
        match stat {
            Stat::Vig => self.vig,
            Stat::Min => self.min,
            Stat::End => self.end,
            Stat::Str => self.str,
            Stat::Dex => self.dex,
            Stat::Int => self.int,
            Stat::Fai => self.fai,
            Stat::Arc => self.arc,
        }
    }

    pub fn set(&mut self, stat: Stat, value: f64) {
        *match stat {
            Stat::Vig => &mut self.vig,
            Stat::Min => &mut self.min,
            Stat::End => &mut self.end,
            Stat::Str => &mut self.str,
            Stat::Dex => &mut self.dex,
            Stat::Int => &mut self.int,
            Stat::Fai => &mut self.fai,
            Stat::Arc => &mut self.arc,
        } = value;
    }
}

/// Some of a character's stats (`Partial<Stats>`)
#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize, Serialize)]
pub struct PartialStats {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vig: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub str: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dex: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub int: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fai: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arc: Option<f64>,
}

impl PartialStats {
    pub fn get(&self, stat: Stat) -> Option<f64> {
        match stat {
            Stat::Vig => self.vig,
            Stat::Min => self.min,
            Stat::End => self.end,
            Stat::Str => self.str,
            Stat::Dex => self.dex,
            Stat::Int => self.int,
            Stat::Fai => self.fai,
            Stat::Arc => self.arc,
        }
    }
}

pub fn get_stat_label(stat: Stat) -> &'static str {
    match stat {
        Stat::Vig => "Vigor",
        Stat::Min => "Mind",
        Stat::End => "Endurance",
        Stat::Str => "Strength",
        Stat::Dex => "Dexterity",
        Stat::Int => "Intelligence",
        Stat::Fai => "Faith",
        Stat::Arc => "Arcane",
    }
}

/// A character's level is the sum of their stats minus this number
const LEVEL_OFFSET: f64 = 79.0;

pub fn get_character_level(stats: &Stats) -> f64 {
    ALL_STATS
        .iter()
        .fold(0.0, |sum, &stat| sum + stats.get(stat))
        - LEVEL_OFFSET
}

/// @returns the stats to optimize from: planned stats where set (at least the class's base, at
/// most 99), and the current stats otherwise
pub fn get_planned_stats(stats: &Stats, planned: &PartialStats, base_stats: &Stats) -> Stats {
    let mut plan = *stats;
    for stat in ALL_STATS {
        if let Some(value) = planned.get(stat) {
            plan.set(stat, f64::min(99.0, f64::max(base_stats.get(stat), value)));
        }
    }
    plan
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub enum StartingClassName {
    Vagabond,
    Warrior,
    Hero,
    Bandit,
    Astrologer,
    Prophet,
    Samurai,
    Prisoner,
    Confessor,
    Wretch,
    #[serde(rename = "Idus Knight")]
    IdusKnight,
    #[serde(rename = "Heavy Knight")]
    HeavyKnight,
}

#[allow(clippy::too_many_arguments)]
const fn stats(
    vig: f64,
    min: f64,
    end: f64,
    str: f64,
    dex: f64,
    int: f64,
    fai: f64,
    arc: f64,
) -> Stats {
    Stats {
        vig,
        min,
        end,
        str,
        dex,
        int,
        fai,
        arc,
    }
}

/// Every starting class's stats, in the TS record's order
pub const STARTING_CLASSES: [(StartingClassName, Stats); 12] = [
    (
        StartingClassName::Vagabond,
        stats(15.0, 10.0, 11.0, 14.0, 13.0, 9.0, 9.0, 7.0),
    ),
    (
        StartingClassName::Warrior,
        stats(11.0, 12.0, 11.0, 10.0, 16.0, 10.0, 8.0, 9.0),
    ),
    (
        StartingClassName::Hero,
        stats(14.0, 9.0, 12.0, 16.0, 9.0, 7.0, 8.0, 11.0),
    ),
    (
        StartingClassName::Bandit,
        stats(10.0, 11.0, 10.0, 9.0, 13.0, 9.0, 8.0, 14.0),
    ),
    (
        StartingClassName::Astrologer,
        stats(9.0, 15.0, 9.0, 8.0, 12.0, 16.0, 7.0, 9.0),
    ),
    (
        StartingClassName::Prophet,
        stats(10.0, 14.0, 8.0, 11.0, 10.0, 7.0, 16.0, 10.0),
    ),
    (
        StartingClassName::Samurai,
        stats(12.0, 11.0, 13.0, 12.0, 15.0, 9.0, 8.0, 8.0),
    ),
    (
        StartingClassName::Prisoner,
        stats(11.0, 12.0, 11.0, 11.0, 14.0, 14.0, 6.0, 9.0),
    ),
    (
        StartingClassName::Confessor,
        stats(10.0, 13.0, 10.0, 12.0, 12.0, 9.0, 14.0, 9.0),
    ),
    (
        StartingClassName::Wretch,
        stats(10.0, 10.0, 10.0, 10.0, 10.0, 10.0, 10.0, 10.0),
    ),
    // Added after the original ten (CharaInitParam rows 3010 and 3011)
    (
        StartingClassName::IdusKnight,
        stats(10.0, 12.0, 11.0, 13.0, 15.0, 8.0, 11.0, 6.0),
    ),
    (
        StartingClassName::HeavyKnight,
        stats(14.0, 8.0, 17.0, 15.0, 11.0, 7.0, 8.0, 9.0),
    ),
];

impl StartingClassName {
    pub fn stats(self) -> Stats {
        STARTING_CLASSES
            .iter()
            .find(|(name, _)| *name == self)
            .map(|(_, stats)| *stats)
            .expect("every class has stats")
    }
}
