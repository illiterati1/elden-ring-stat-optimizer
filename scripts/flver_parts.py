"""
Names of a character model's weapons that are mask parts, from its FLVER (unpacked from chr/<model>.chrbnd.dcx with
WitchyBND into chr/<model>-chrbnd-dcx/<model>.flver).

NpcParam modelDispMask<N> shows the model's meshes whose material is named "#NN#...", e.g. a
weapon. Weapons' material files are named "..._WP_...". The rest of the material's name says what
the weapon is ("#04#_Spear"), or else its material file does ("C[c3500]_WP_scythe.matxml"). Where
either has a player weapon's model ("WP_A_0400": EquipParamWeapon equipModelId 400), it's named as
that weapon (Scimitar).
"""

import os
import re
import struct

HEADER_SIZE = 0x80
DUMMY_SIZE = 0x40
MATERIAL_SIZE = 0x20


def read_string(data, offset):
    end = offset
    while data[end:end + 2] != b"\0\0":
        end += 2
    return data[offset:end].decode("utf-16-le")


def part_name(material, mtd, weapon_models):
    """
    @returns a part's name: the player weapon whose model it uses, if any, or else from its
    material's name or, if that's only its mask, its material file
    @param weapon_models {EquipParamWeapon equipModelId: weapon name}
    """
    model = re.search(r"WP_A_(\d{4})", material + mtd, re.I)
    if model and int(model.group(1)) in weapon_models:
        return weapon_models[int(model.group(1))]
    name = re.sub(r"^(c\d+_)?(WP_)?", "", re.sub(r"^#\d+#", "", material).strip(" _"), flags=re.I)
    if not name:
        # e.g. N:\...\C[c3500]_WP_spear_alpha.matxml -> spear
        name = re.sub(r"^C\[c\d+\]_", "", os.path.splitext(re.split(r"[\\/]", mtd)[-1])[0])
        name = re.sub(r"^WP_", "", name, flags=re.I)
        name = re.sub(r"_alpha$", "", name, flags=re.I)
    name = name.replace("_", " ")
    return name[:1].upper() + name[1:]


def read_weapon_part_names(flver_path, weapon_models):
    """@returns {mask bit: weapon name} for the model's masked weapons (the first material's, per bit)"""
    with open(flver_path, "rb") as f:
        data = f.read()
    if data[:6] != b"FLVER\0" or data[6:8] != b"L\0":
        raise ValueError(f"{flver_path}: not a little-endian FLVER")
    dummy_count, material_count = struct.unpack_from("<2i", data, 0x14)
    names = {}
    for i in range(material_count):
        offset = HEADER_SIZE + dummy_count * DUMMY_SIZE + i * MATERIAL_SIZE
        name_offset, mtd_offset = struct.unpack_from("<2i", data, offset)
        material = read_string(data, name_offset)
        mask = re.match(r"#(\d+)#", material)
        mtd = read_string(data, mtd_offset)
        if mask and re.search(r"_WP_", mtd, re.I):
            names.setdefault(int(mask.group(1)), part_name(material, mtd, weapon_models))
    return names


def model_weapon_names(chr_dir, weapon_models):
    """
    @returns a function of a model ("c3500") giving its {mask bit: weapon name}, or {} if it isn't unpacked
    @param weapon_models {EquipParamWeapon equipModelId: weapon name}
    """
    cache = {}

    def get(model):
        if model not in cache:
            path = os.path.join(chr_dir, f"{model}-chrbnd-dcx", f"{model}.flver")
            cache[model] = read_weapon_part_names(path, weapon_models) if os.path.exists(path) else {}
        return cache[model]

    return get
