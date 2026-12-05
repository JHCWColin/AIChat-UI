# Video Export

Use this guide to plan and verify a finished video render. Use `animated-video` for storyboards, scene composition, and timing. Confirm the requested size, frame rate, duration, format, and audio requirements before encoding.

## Before the first full render

Draw a few frames at full size, at the moments with the most on screen, and look at them. For a web page, capture the same view and pixel dimensions you will film. Check the first and last frames, the densest scene, and a transition. Review sound and caption timing separately when applicable.

## Rendering

- Use `ffmpeg -version` and `ffmpeg -encoders` in Agent Shell to check the executable and required codec. The Windows x64, macOS arm64, and Linux x64 desktop builds include `ffmpeg` and `ffprobe`. On other builds use available local executables. Capture animated frames or scenes from the source before converting a browser animation to a video file.
- If the source is split into scenes, encode them with matching dimensions, frame rate, codecs, and stream parameters. Join them with stream copy only when the settings are compatible. A crossfade between clips requires rendering the overlap.
- Write each scene or candidate export to a temporary name with the intended extension. Rename it after encoding succeeds and checks pass. An interrupted render can leave a short file that still opens.
- Check duration, dimensions, playable video, and audio or captions as required. Use an available probe such as `ffprobe` or the renderer's export report, then review representative playback.
- Re-render just the affected scenes when a localized change allows it. Remux unchanged streams when the requested change and container support it.

This encodes an MPEG-4 Part 2 video in an MP4 container from prepared even-sized PNG frames numbered from 1. Set the input rate to the actual sequence frame rate:

```text
ffmpeg -framerate 30 -start_number 1 -i "frames/%04d.png" -c:v mpeg4 -q:v 3 -pix_fmt yuv420p -movflags +faststart "candidate.mp4"
ffprobe -v error -show_entries stream=codec_name,width,height,r_frame_rate:format=duration,size -of json "candidate.mp4"
```

If the deliverable requires H.264, the Windows bundled FFmpeg provides `libopenh264`. For another FFmpeg build, check `ffmpeg -encoders` for an available H.264 encoder. Verify with a short encode and confirm `codec_name` with `ffprobe` before labeling the file H.264.

Deliver a verified video with `deliver_file`. If rendering tools are absent, deliver the source or export plan and state which encoding or capture step must still run.
