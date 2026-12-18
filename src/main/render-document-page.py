import io
import json
import sys
import warnings
from pathlib import Path


def render_pdf(source, number, edge):
    import pypdfium2 as pdfium

    document = pdfium.PdfDocument(source)
    try:
        total = len(document)
        if number > total:
            return None, total
        document.init_forms()
        page = document[number - 1]
        try:
            scale = (edge - 1) / max(page.get_size())
            bitmap = page.render(scale=scale, may_draw_forms=True)
            try:
                return bitmap.to_pil().copy(), total
            finally:
                bitmap.close()
        finally:
            page.close()
    finally:
        document.close()


def render_frame(source, number, edge):
    from PIL import Image, ImageOps

    Image.MAX_IMAGE_PIXELS = 36_000_000
    warnings.simplefilter("error", Image.DecompressionBombWarning)
    with Image.open(source) as document:
        # APNG can include a default still that precedes the animation frames.
        offset = int(bool(document.info.get("default_image")))
        total = getattr(document, "n_frames", 1) - offset
        if number > total:
            return None, total
        document.seek(number - 1 + offset)
        image = ImageOps.exif_transpose(document).convert("RGBA")
        image.thumbnail((edge, edge), Image.Resampling.LANCZOS)
        return image, total


def render(source, kind, number, edge, limit):
    from PIL import Image

    rasterize = render_frame if kind == "frame" else render_pdf
    image, total = rasterize(source, number, edge)
    if image is None:
        return {"success": False, "totalPages": total, "error": "The requested page, slide, or frame exceeds the count."}
    background = Image.new("RGB", image.size, "white")
    rgba = image.convert("RGBA")
    background.paste(rgba, mask=rgba.getchannel("A"))
    output = io.BytesIO()
    background.save(output, format="PNG")
    mime_type = "image/png"
    if output.tell() > limit:
        output = io.BytesIO()
        background.save(output, format="JPEG", quality=88)
        mime_type = "image/jpeg"
    if output.tell() > limit:
        return {"success": False, "error": "The page image is too large. Retry with lower detail."}
    Path("page-image").write_bytes(output.getbuffer())
    return {"success": True, "totalPages": total, "nextPage": number + 1 if number < total else None,
            "width": image.width, "height": image.height, "mimeType": mime_type}


source, kind, page, edge, limit = sys.argv[1:]
try:
    result = render(source, kind, int(page), int(edge), int(limit))
except (ImportError, AttributeError):
    result = {"success": False, "error": "The renderer requires the bundled Agent Python runtime or a system Python with pypdfium2 and Pillow."}
except Exception:
    result = {"success": False, "error": "The file could not be rendered. It may be damaged, locked, or use an unsupported encoding."}
print(json.dumps(result))
