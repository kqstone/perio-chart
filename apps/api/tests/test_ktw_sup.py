from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.schemas import (
    ChartCreatePayload,
    ChartUpdatePayload,
    PatientExportPackage,
    preserve_optional_metric_fields,
)


def test_accepts_optional_ktw_and_sup_fields():
    p = ChartCreatePayload(
        data={
            "16": {
                "tooth_type": "natural",
                "keratinized_tissue_width": 0,
                "suppuration_buccal": [True, False, False],
                "suppuration_lingual": [False, False, False],
            },
            "17": {
                "tooth_type": "natural",
                "keratinized_tissue_width": 15,
            },
            "26": {
                "tooth_type": "implant",
                "keratinized_tissue_width": 2,
                "suppuration_buccal": [False, False, False],
                "suppuration_lingual": [False, False, False],
            },
        },
        visible_items=["pd", "gm", "bop", "pi", "mob", "furc", "ktw", "sup"],
    )
    assert p.data["16"]["keratinized_tissue_width"] == 0
    assert p.data["17"]["keratinized_tissue_width"] == 15


@pytest.mark.parametrize("bad_ktw", [-1, 16, 2.5, True, "3"])
def test_rejects_invalid_ktw(bad_ktw):
    with pytest.raises(ValidationError):
        ChartUpdatePayload(data={"16": {"keratinized_tissue_width": bad_ktw}})


@pytest.mark.parametrize("bad_sup", [[True, False], [True, False, 1], "yes", [True, False, False, False]])
def test_rejects_invalid_sup(bad_sup):
    with pytest.raises(ValidationError):
        ChartUpdatePayload(data={"16": {"suppuration_buccal": bad_sup}})


def test_preserve_optional_metric_fields_protects_old_client_writes():
    existing = {
        "16": {
            "tooth_type": "natural",
            "keratinized_tissue_width": 0,
            "suppuration_buccal": [True, False, False],
            "suppuration_lingual": [False, False, False],
        },
        "18": {
            "tooth_type": "natural",
            "keratinized_tissue_width": 3,
            "suppuration_buccal": [False, True, False],
        },
    }
    incoming_old_client = {
        "16": {"tooth_type": "natural", "probing_depth_buccal": [4, 3, 4]},
        "18": {"tooth_type": "missing"},
    }
    merged = preserve_optional_metric_fields(existing, incoming_old_client)
    assert merged["16"]["keratinized_tissue_width"] == 0
    assert merged["16"]["suppuration_buccal"] == [True, False, False]
    assert merged["16"]["suppuration_lingual"] == [False, False, False]
    # Missing tooth is NOT preserved
    assert "keratinized_tissue_width" not in merged["18"]
    assert "suppuration_buccal" not in merged["18"]

    # Explicit null clears KTW and removes SUP sentinel
    cleared = preserve_optional_metric_fields(
        existing,
        {
            "16": {
                "tooth_type": "natural",
                "keratinized_tissue_width": None,
                "suppuration_buccal": None,
                "suppuration_lingual": None,
            }
        },
    )
    assert cleared["16"]["keratinized_tissue_width"] is None
    assert "suppuration_buccal" not in cleared["16"]
    assert "suppuration_lingual" not in cleared["16"]


def test_export_package_accepts_v1_v2_v3_and_rejects_v4():
    base_patient = {"record_no": "R1", "name": "Test", "charts": []}
    for v in (1, 2, 3):
        pkg = PatientExportPackage(schema_version=v, patients=[base_patient])
        assert pkg.schema_version == v
    with pytest.raises(ValidationError):
        PatientExportPackage(schema_version=4, patients=[base_patient])
