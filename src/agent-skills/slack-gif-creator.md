# Slack GIF Creator

Use this guide for a short looping GIF intended as Slack emoji or for a message. For emoji, start at 128 × 128 pixels and keep the action under about three seconds. For messages, around 480 pixels on the longest edge is a useful starting size when the motion warrants it. These are design recommendations. Check Slack's current limits if the result needs to pass a specific upload check.

## Design the loop

- Make the subject readable at the displayed size. Give small graphics a clear silhouette and visible contrast. Preview an emoji at chat size as well as at its exported size.
- Use a single recognizable motion such as a pulse, bounce, slide, or spin. Plan how the final frame returns to the first and allow a short hold on the readable pose.
- Use user-provided artwork directly when requested, or derive colors and motion direction from it when it is a reference. Draw any needed original shapes with the project's existing tools. Avoid relying on an emoji font for pixels that should look the same on every device.

## Encode and verify

- An animation plan or browser prototype can use HTML Canvas, CSS, and JavaScript. In Agent Shell, check `ffmpeg -version` and `ffprobe -version`, then use FFmpeg to encode the source frames. The Windows x64, macOS arm64, and Linux x64 desktop builds include both commands and Python with Pillow. On other builds use an available local encoder.
- Aim for a modest frame rate, often 10–15 fps for emoji, and a palette that preserves the critical colors. If needed, shorten the loop or reduce the palette, dimensions, or number of frames.
- Open the exported GIF. Check the loop seam, timing, dimensions, transparency if used, and final byte size. Deliver the verified file with `deliver_file`. If the machine has no usable encoder, provide the editable motion source or storyboard and identify the missing encoding step.

For prepared PNG frames numbered from 1, this encodes an infinite 12 fps loop:

```text
ffmpeg -framerate 12 -start_number 1 -i "frames/%04d.png" -filter_complex "[0:v]split[a][b];[a]palettegen[p];[b][p]paletteuse" -loop 0 "preview.gif"
ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height:format=duration,size -of json "preview.gif"
```
