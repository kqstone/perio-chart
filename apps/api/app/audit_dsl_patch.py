"""Generate PII-free PerioDSL 2.0 net-diff audit patches for chart changes."""

from __future__ import annotations

import hashlib
from typing import Any

UPPER_FDI_DISPLAY = (
    18, 17, 16, 15, 14, 13, 12, 11,
    21, 22, 23, 24, 25, 26, 27, 28,
)
LOWER_FDI_DISPLAY = (
    48, 47, 46, 45, 44, 43, 42, 41,
    31, 32, 33, 34, 35, 36, 37, 38,
)
FDI_DISPLAY_ORDER = UPPER_FDI_DISPLAY + LOWER_FDI_DISPLAY
UPPER_MOLARS = frozenset({16, 17, 18, 26, 27, 28})
MOLARS = frozenset({16, 17, 18, 26, 27, 28, 36, 37, 38, 46, 47, 48})
DEFAULT_MAX_BYTES = 16_384


def _clean_decimal(n: float | int) -> str:
    val = float(n)
    if val == 0:
        return "0"
    if val.is_integer():
        return str(int(val))
    text = f"{val:.2f}".rstrip("0").rstrip(".")
    return "0" if text == "-0" else text


def _as_triple(val: Any) -> list[int | None]:
    if not isinstance(val, list):
        return [None, None, None]
    out: list[int | None] = []
    for i in range(3):
        item = val[i] if i < len(val) else None
        out.append(item if isinstance(item, int) and not isinstance(item, bool) else None)
    return out


def _as_bool_triple(val: Any) -> list[bool] | None:
    if not isinstance(val, list) or len(val) != 3:
        return None
    if all(isinstance(v, bool) for v in val):
        return [bool(v) for v in val]
    return None


def _as_plaque(val: Any) -> list[bool | None]:
    if not isinstance(val, list):
        return [None, None, None, None]
    out: list[bool | None] = []
    for i in range(4):
        item = val[i] if i < len(val) else None
        out.append(bool(item) if isinstance(item, bool) else None)
    return out


def _fmt_depth_triple(values: list[int | None]) -> str:
    can_compact = all(v is None or (0 <= v <= 9) for v in values)
    sep = "" if can_compact else ","
    return sep.join("_" if v is None else str(v) for v in values)


def _fmt_bool3(values: list[bool]) -> str:
    if all(values):
        return "+"
    if not any(values):
        return "-"
    return "".join("+" if v else "-" for v in values)


def _depth_diff_tokens(name: str, b_tooth: dict, a_tooth: dict) -> list[str]:
    bb = _as_triple(b_tooth.get(f"{'probing_depth' if name == 'pd' else 'recession'}_buccal"))
    bl = _as_triple(b_tooth.get(f"{'probing_depth' if name == 'pd' else 'recession'}_lingual"))
    ab = _as_triple(a_tooth.get(f"{'probing_depth' if name == 'pd' else 'recession'}_buccal"))
    al = _as_triple(a_tooth.get(f"{'probing_depth' if name == 'pd' else 'recession'}_lingual"))
    bc = bb != ab
    lc = bl != al
    if not bc and not lc:
        return []
    if bc and lc:
        if all(v is None for v in ab) and all(v is None for v in al):
            return [f"{name}=_"]
        return [f"{name}={_fmt_depth_triple(ab)}/{_fmt_depth_triple(al)}"]
    if bc:
        return [f"{name}.b={'_' if all(v is None for v in ab) else _fmt_depth_triple(ab)}"]
    return [f"{name}.l={'_' if all(v is None for v in al) else _fmt_depth_triple(al)}"]


def _bool_diff_tokens(name: str, field_prefix: str, b_tooth: dict, a_tooth: dict) -> list[str]:
    bb = _as_bool_triple(b_tooth.get(f"{field_prefix}_buccal"))
    bl = _as_bool_triple(b_tooth.get(f"{field_prefix}_lingual"))
    ab = _as_bool_triple(a_tooth.get(f"{field_prefix}_buccal"))
    al = _as_bool_triple(a_tooth.get(f"{field_prefix}_lingual"))
    bc = bb != ab
    lc = bl != al
    if not bc and not lc:
        return []
    out: list[str] = []
    if bc and lc:
        if ab is None and al is None:
            return [f"{name}=_"]
        if ab is not None and al is not None:
            bm = _fmt_bool3(ab)
            lm = _fmt_bool3(al)
            if bm == "-" and lm == "-":
                return [f"{name}=-"]
            if bm == "+" and lm == "+":
                return [f"{name}=+"]
            return [f"{name}={bm}/{lm}"]
    if bc:
        out.append(f"{name}.b={'_' if ab is None else _fmt_bool3(ab)}")
    if lc:
        out.append(f"{name}.l={'_' if al is None else _fmt_bool3(al)}")
    return out


def _fmt_furc(fdi: int, tooth: dict) -> str:
    if tooth.get("tooth_type") == "implant" or fdi not in MOLARS:
        return ""
    fb = tooth.get("furcation_buccal")
    fl = tooth.get("furcation_lingual")
    b = fb[0] if isinstance(fb, list) and len(fb) >= 1 and isinstance(fb[0], int) and not isinstance(fb[0], bool) else None
    ml = fl[0] if isinstance(fl, list) and len(fl) >= 1 and isinstance(fl[0], int) and not isinstance(fl[0], bool) else None
    if fdi in UPPER_MOLARS:
        dl = fl[1] if isinstance(fl, list) and len(fl) >= 2 and isinstance(fl[1], int) and not isinstance(fl[1], bool) else None
        if b is None and ml is None and dl is None:
            return "furc=_"
        if b is not None and ml == b and dl == b:
            return f"furc={b}"
        return f"furc={'_' if b is None else b}/{'_' if ml is None else ml},{'_' if dl is None else dl}"
    if b is None and ml is None:
        return "furc=_"
    if b is not None and ml == b:
        return f"furc={b}"
    return f"furc={'_' if b is None else b}/{'_' if ml is None else ml}"


def build_chart_dsl_patch(
    before: dict[str, Any],
    after: dict[str, Any],
    max_bytes: int = DEFAULT_MAX_BYTES,
) -> dict[str, Any]:
    """Return audit metadata fields (`dsl_patch`, `dsl_patch_sha256`, `dsl_patch_truncated`).

    Contains strictly clinical PerioDSL 2.0 tokens — zero PII.
    """
    lines: list[str] = ["@perio 2"]
    meta_tokens: list[str] = []

    if before.get("chart_date") != after.get("chart_date"):
        meta_tokens.append(f"date={after.get('chart_date') or '_'}")
    if before.get("bone_loss_percent") != after.get("bone_loss_percent"):
        bl = after.get("bone_loss_percent")
        meta_tokens.append(f"bl={'_' if bl is None else _clean_decimal(bl)}")
    if (before.get("smoking") or "") != (after.get("smoking") or ""):
        meta_tokens.append(f"smoking={after.get('smoking') or '_'}")
    if before.get("smoking_cigs_per_day") != after.get("smoking_cigs_per_day"):
        cigs = after.get("smoking_cigs_per_day")
        meta_tokens.append(f"cigs={'_' if cigs is None else int(cigs)}")
    if (before.get("systemic") or "") != (after.get("systemic") or ""):
        meta_tokens.append(f"systemic={after.get('systemic') or '_'}")
    if before.get("hba1c") != after.get("hba1c"):
        hb = after.get("hba1c")
        meta_tokens.append(f"hba1c={'_' if hb is None else _clean_decimal(hb)}")
    if (before.get("visible_items") or None) != (after.get("visible_items") or None):
        items = after.get("visible_items")
        meta_tokens.append(
            f"items={','.join(str(x) for x in items) if items else '_'}"
        )
    if meta_tokens:
        lines.append(f"@meta {' '.join(meta_tokens)}")

    a_data = after.get("data") if isinstance(after.get("data"), dict) else {}
    b_data = before.get("data") if isinstance(before.get("data"), dict) else {}

    for fdi in FDI_DISPLAY_ORDER:
        key = str(fdi)
        bt = b_data.get(key) if isinstance(b_data.get(key), dict) else {}
        at = a_data.get(key) if isinstance(a_data.get(key), dict) else {}
        b_type = bt.get("tooth_type") or "natural"
        a_type = at.get("tooth_type") or "natural"

        if a_type == "missing":
            if b_type != "missing":
                lines.append(f"{fdi} missing")
            continue

        tokens: list[str] = []
        if b_type != a_type:
            tokens.append(str(a_type))
        cmp_tooth = {} if (b_type == "missing" and a_type != "missing") else bt

        tokens.extend(_depth_diff_tokens("pd", cmp_tooth, at))
        tokens.extend(_depth_diff_tokens("gm", cmp_tooth, at))
        tokens.extend(_bool_diff_tokens("bop", "bleeding", cmp_tooth, at))
        tokens.extend(_bool_diff_tokens("sup", "suppuration", cmp_tooth, at))

        bp = _as_plaque(cmp_tooth.get("plaque"))
        ap = _as_plaque(at.get("plaque"))
        if bp != ap:
            if all(v is None for v in ap):
                tokens.append("pi=_")
            elif all(v is False for v in ap):
                tokens.append("pi=-")
            elif all(v is True for v in ap):
                tokens.append("pi=+")
            else:
                tokens.append(
                    "pi=" + "".join("+" if v is True else ("-" if v is False else "_") for v in ap)
                )

        if cmp_tooth.get("mobility") != at.get("mobility"):
            mob = at.get("mobility")
            tokens.append(f"mob={'_' if mob is None else mob}")

        if a_type != "implant" and fdi in MOLARS and (
            (cmp_tooth.get("furcation_buccal") or None) != (at.get("furcation_buccal") or None)
            or (cmp_tooth.get("furcation_lingual") or None) != (at.get("furcation_lingual") or None)
        ):
            furc = _fmt_furc(fdi, at)
            if furc:
                tokens.append(furc)

        if cmp_tooth.get("keratinized_tissue_width") != at.get("keratinized_tissue_width"):
            ktw = at.get("keratinized_tissue_width")
            tokens.append(f"ktw={'_' if ktw is None else ktw}")

        if tokens:
            lines.append(f"{fdi} {' '.join(tokens)}")

    if len(lines) == 1:
        return {}

    full = "\n".join(lines)
    raw_bytes = full.encode("utf-8")
    truncated = False
    if len(raw_bytes) > max_bytes:
        truncated = True
        kept: list[str] = []
        used = 0
        for line in lines:
            add = len((line if not kept else f"\n{line}").encode("utf-8"))
            if used + add > max_bytes:
                break
            kept.append(line)
            used += add
        full = "\n".join(kept)
        raw_bytes = full.encode("utf-8")

    return {
        "dsl_patch": full,
        "dsl_patch_sha256": hashlib.sha256(raw_bytes).hexdigest(),
        "dsl_patch_truncated": truncated,
    }
