# Animated Video

Use this outline for designing motion graphics, animated scenes, or video-style HTML. Build scenes by composing timed visual elements inside a stage. For interactive prototypes, CSS transitions and plain JavaScript state are sufficient. Resist the urge to add titles to the actual HTML page unless the brief calls for them.

## Plan the scenes

1. Define the message, audience, aspect ratio, duration, and output. Choose the visual idea that should be clear even with the sound off.
2. Make a scene list with start and end times, the action in each scene, and what should stay readable during the action. Make the opening establish the subject and allow a readable hold at the end.
3. Assign visual elements their own visible intervals. Plan entry and exit, position, scale, and opacity. Use interpolation and easing to communicate weight, continuity, or a change in state. Align transitions with the story beats.

## Build and check playback

For a video-style HTML result, use a stage that scales to its container. Use a shared timeline so play, pause, and scrubbing all show the correct state. Implement timed element visibility and interpolation with the project's existing stack, CSS, the Web Animations API, or the browser's frame loop.

Check a few frames at the intended size, especially the most crowded moments. Check the first and last frames, scene boundaries, text holds, and playback after scrubbing. When the user only wants direction, deliver a storyboard or timing outline. When implementing an HTML scene, provide the workspace path and state what was tested.
