from app.package.forecast import with_forecast


def test_master_preserves_standard_hls_and_reserves_largest_audio_option(tmp_path):
    for name, size in (("stereo", 512), ("surround", 2048), ("video", 1024)):
        folder = tmp_path / "package" / name
        folder.mkdir(parents=True)
        (folder / "playlist.m3u8").write_text("#EXTM3U\n#EXTINF:6.006,\nseg-1.m4s\n")
        (folder / "seg-1.m4s").write_bytes(b"m" * size)
    master = tmp_path / "master-hevc-sdr.m3u8"
    body = (
        b'#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="package/stereo/playlist.m3u8"\n'
        b'#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="package/surround/playlist.m3u8"\n'
        b'#EXT-X-STREAM-INF:BANDWIDTH=8000000,AUDIO="a"\npackage/video/playlist.m3u8\n'
    )
    master.write_bytes(body)
    assert (
        with_forecast(master, body) == body + b"#VOD-BUDGET:package/video/playlist.m3u8:[6006,3]\n"
    )
    assert master.read_bytes() == body
    external = body.replace(b"package/video", b"../unrelated")
    assert with_forecast(master, external) == external
