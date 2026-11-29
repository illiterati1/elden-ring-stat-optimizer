"""
Print what a skill's hit window makes: its behavior, then each bullet it shoots, the bullets those
make on hitting (HitBulletID) or over time (intervalCreateBulletId), and each one's attack.

    python3 -I scripts/bullet_chain.py 600801500        # a BehaviorParam_PC ID
    python3 -I scripts/bullet_chain.py bullet:2980      # a Bullet ID
    python3 -I scripts/bullet_chain.py atk:301005906    # an AtkParam_Pc ID

A skill window's behavior is 600000000 + the weapon's behaviorVariationId * 1000 + judge % 1000 (its
judge from `tools/er-logger/tae_windows.py --full`); a behavior with refType 1 shoots a bullet, 0
attacks directly. Use it to explain a hit that lands later, more or fewer times, or not at all:
how far a bullet flies (life, speeds, dist), how big it grows (hitRadius to hitRadiusMax over
spreadTime), when it explodes (expDelay), how often it can hit again (dmgHitRecordLifeTime), and
what it makes next. Only fields that aren't 0 or -1 are printed.
"""

import csv
import os
import sys

DATA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data")
BULLET_FIELDS = [
    "atkId_Bullet", "life", "dist", "shootInterval", "initVellocity", "maxVellocity", "minVellocity",
    "accelTime", "accelInVelocity", "accelOutVelocity", "hitRadius", "hitRadiusMax", "spreadTime",
    "expDelay", "dmgHitRecordLifeTime", "numShoot", "shootAngleInterval", "homingAngle",
    "launchConditionType", "FollowType", "EmittePosType", "isPenetrateChr", "isPenetrateObj",
    "randomCreateRadius", "intervalCreateTimeMin", "intervalCreateTimeMax", "intervalCreateWaitTime",
    "spEffectId0", "spEffectId1", "spEffectId2", "spEffectId3", "spEffectId4", "HitBulletID",
    "intervalCreateBulletId",
]
ATTACK_PREFIXES = (
    "atkPhys", "atkMag", "atkFire", "atkThun", "atkDark", "atkStam", "atkSuperArmor", "atkAttribute",
    "spAttribute", "isArrowAtk", "spEffectId", "statusAilmentAtkPowerCorrectRate", "subCategory",
)
EMPTY = {"", "0", "0.0", "-1", "-1.0"}


def load(name):
    with open(os.path.join(DATA, f"{name}-vanilla.csv"), encoding="utf-8-sig") as file:
        return {row["id"]: row for row in csv.DictReader(file)}


behaviors, bullets, attacks = load("BehaviorParam_PC"), load("Bullet"), load("AtkParam_Pc")


def set_fields(row, fields):
    return {field: row[field] for field in fields if row.get(field, "") not in EMPTY}


def show_attack(attack_id, indent):
    row = attacks.get(attack_id)
    if row:
        fields = [field for field in row if field.startswith(ATTACK_PREFIXES)]
        print(f"{indent}atk {attack_id} {set_fields(row, fields)}")


def show_bullet(bullet_id, indent="", seen=None):
    seen = seen if seen is not None else set()
    row = bullets.get(bullet_id)
    if row is None:
        print(f"{indent}bullet {bullet_id}: not found")
        return
    if bullet_id in seen:
        print(f"{indent}bullet {bullet_id} (again)")
        return
    seen.add(bullet_id)
    print(f"{indent}bullet {bullet_id} {set_fields(row, BULLET_FIELDS)}")
    show_attack(row["atkId_Bullet"], indent + "  ")
    for field in ("HitBulletID", "intervalCreateBulletId"):
        if row[field] not in EMPTY:
            print(f"{indent}  {field} →")
            show_bullet(row[field], indent + "    ", seen)


for arg in sys.argv[1:]:
    kind, _, row_id = arg.rpartition(":")
    if kind == "bullet":
        show_bullet(row_id)
    elif kind == "atk":
        show_attack(row_id, "")
    elif row_id in behaviors:
        row = behaviors[row_id]
        print(f"behavior {row_id} {set_fields(row, ['refType', 'refId', 'stamina', 'category', 'consumeSA'])}")
        if row["refType"] == "1":
            show_bullet(row["refId"], "  ")
        else:
            show_attack(row["refId"], "  ")
    else:
        print(f"{arg}: no such behavior (use bullet:ID or atk:ID for those)")
