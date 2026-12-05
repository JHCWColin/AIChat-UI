# Code-Drawn Watercolor

Use this guide when the user asks for an original watercolor-style illustration made with code, or wants an editable procedural painting.

## Build the scene

Work back to front and light to dark. Reserve whites by leaving paper unpainted. Use translucent overlapping washes and variations around the edges. Two thin layers often read better than one heavy flat shape. Keep distant forms cool, soft, and low contrast. Let the foreground carry sharper edges and darker accents where the subject needs them.

Give the scene a stable seed for procedural texture and placement. A standalone HTML file with the browser's Canvas 2D API can use gradients, low-opacity paths, and a sparse paper texture. Reuse an existing project renderer when it supports the required output. Set the requested aspect ratio and keep scale consistent across layers.

## Inspect and refine

Render a small preview with the tools available on the machine. Check the silhouette, depth, and the two details that most weaken the image. Adjust the relevant layers and preview again with the same seed. If a PNG is requested, use a working canvas export or the available local renderer. Keep the editable scene source alongside the image and use `deliver_file` for the finished artifact.
