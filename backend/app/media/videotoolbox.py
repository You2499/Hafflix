"""Production video inputs must produce actual VideoToolbox hardware frames."""

VT_INPUT = (
    "-hwaccel", "videotoolbox",
    "-hwaccel_output_format", "videotoolbox_vld",
    "-xerror",
)


def download_filter(ten_bit: bool) -> str:
    # hwdownload refuses software frames. Keep the native precision until
    # scaling, grading or measurement explicitly needs a different format.
    return "hwdownload,format=" + ("p010le" if ten_bit else "nv12")
