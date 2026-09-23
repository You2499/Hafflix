from app.qc.publication import PublicationEvidence


def test_publication_requires_every_gate() -> None:
    evidence = PublicationEvidence(
        source_verified=True,
        video_renditions_ready=True,
        audio_delivery_ready=True,
        subtitles_valid=True,
        package_ready=True,
        manifests_ready=True,
        trickplay_ready=True,
        qc_pass=True,
        browser_qualification_pass=True,
    )
    assert evidence.can_publish()


def test_publication_rejects_partial_processing() -> None:
    evidence = PublicationEvidence(
        source_verified=True,
        video_renditions_ready=True,
        audio_delivery_ready=True,
        subtitles_valid=True,
        package_ready=True,
        manifests_ready=True,
        trickplay_ready=True,
        qc_pass=True,
        browser_qualification_pass=False,
    )
    assert not evidence.can_publish()
