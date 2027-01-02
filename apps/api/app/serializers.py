from __future__ import annotations

from app.models import Chart, MergedView, Patient


def patient_summary(patient: Patient, chart_count: int, last_chart_date) -> dict:
    return {
        "id": str(patient.id),
        "record_no": patient.record_no,
        "name": patient.name,
        "gender": patient.gender,
        "birth_date": patient.birth_date,
        "phone": patient.phone or "",
        "id_card": patient.id_card or "",
        "version": int(patient.version or 1),
        "created_at": patient.created_at.isoformat(),
        "updated_at": patient.updated_at.isoformat(),
        "chart_count": int(chart_count),
        "last_chart_date": last_chart_date.isoformat() if last_chart_date else None,
    }


def chart_summary(chart: Chart) -> dict:
    return {
        "id": str(chart.id),
        "patient_id": str(chart.patient_id),
        "chart_date": chart.chart_date.isoformat(),
        "bone_loss_percent": chart.bone_loss_percent,
        "smoking": chart.smoking,
        "smoking_cigs_per_day": chart.smoking_cigs_per_day,
        "systemic": chart.systemic,
        "hba1c": chart.hba1c,
        "visible_items": chart.visible_items,
        "version": int(chart.version or 1),
        "created_at": chart.created_at.isoformat(),
        "updated_at": chart.updated_at.isoformat(),
    }


def patient_detail(patient: Patient, charts: list[Chart]) -> dict:
    return {
        "id": str(patient.id),
        "record_no": patient.record_no,
        "name": patient.name,
        "gender": patient.gender,
        "birth_date": patient.birth_date,
        "phone": patient.phone or "",
        "id_card": patient.id_card or "",
        "version": int(patient.version or 1),
        "created_at": patient.created_at.isoformat(),
        "updated_at": patient.updated_at.isoformat(),
        "charts": [chart_summary(c) for c in charts],
    }


def chart_detail(chart: Chart, patient: Patient) -> dict:
    return {
        **chart_summary(chart),
        "patient_name": patient.name,
        "patient_record_no": patient.record_no,
        "data": chart.data or {},
    }


def merged_view_summary(view: MergedView) -> dict:
    return {
        "id": str(view.id),
        "patient_id": str(view.patient_id),
        "source_ids": [str(s) for s in (view.source_ids or [])],
        "display_date": view.display_date.isoformat() if view.display_date else None,
        "strategy": view.strategy,
        "resolutions": dict(view.resolutions or {}),
        "conflict_of_id": str(view.conflict_of_id) if view.conflict_of_id else None,
        "is_conflict_copy": view.conflict_of_id is not None,
        "version": int(view.version or 1),
        "created_at": view.created_at.isoformat(),
        "updated_at": view.updated_at.isoformat(),
    }
