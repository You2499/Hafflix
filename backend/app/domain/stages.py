from app.domain.models import ProcessingStage

OFFLINE_STAGE_ORDER: tuple[ProcessingStage, ...] = (
    ProcessingStage.INGEST,
    ProcessingStage.PROBE,
    ProcessingStage.INTEGRITY,
    ProcessingStage.TIMELINE,
    ProcessingStage.COLOR,
    ProcessingStage.AUDIO,
    ProcessingStage.SCENES,
    ProcessingStage.COMPLEXITY,
    ProcessingStage.THUMBNAILS,
    ProcessingStage.SUBTITLES,
    ProcessingStage.ENCODE_PLAN,
    ProcessingStage.QUALITY_SEARCH,
    ProcessingStage.VIDEO,
    ProcessingStage.AUDIO_DELIVERY,
    ProcessingStage.PACKAGE,
    ProcessingStage.HLS,
    ProcessingStage.TRICKPLAY,
    ProcessingStage.MANIFESTS,
    ProcessingStage.QC,
    ProcessingStage.BROWSER_QUALIFICATION,
    ProcessingStage.PUBLISH,
    ProcessingStage.CLEANUP,
)


RUNTIME_PROCESSING_IS_FORBIDDEN = True
REQUIRED_PUBLISH_CONDITIONS = frozenset(
    {"QC_PASS", "BROWSER_PASS", "MANIFESTS_PRESENT", "SUBTITLES_VALID"}
)
