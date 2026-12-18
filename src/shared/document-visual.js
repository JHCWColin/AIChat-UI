(function (root, factory) {
    const api = factory();
    if (typeof module === "object" && module.exports) module.exports = api;
    else root.AIUIDocumentVisual = api;
})(globalThis, function () {
    const formats = {
        pdf: ["pdf"],
        slide: ["ppt", "pptx", "pptm", "pps", "ppsx", "ppsm", "pot", "potx", "potm", "odp", "otp", "fodp"],
        sheet: ["xls", "xlsx", "xlsm", "xlsb", "xlt", "xltx", "xltm", "ods", "ots", "fods"],
        page: ["doc", "docx", "docm", "dot", "dotx", "dotm", "rtf", "odt", "ott", "fodt",
            "odg", "otg", "fodg", "pub", "vsd", "vsdx", "svg"],
        frame: ["png", "apng", "jpg", "jpeg", "jfif", "webp", "gif", "bmp", "dib", "ico", "tif", "tiff",
            "avif", "jp2", "j2k", "jpx", "tga", "pcx", "psd", "ppm", "pgm", "pbm"]
    };
    const kinds = new Map(Object.entries(formats).flatMap(([kind, extensions]) =>
        extensions.map(extension => [extension, kind])));
    const ordinaryImages = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg"]);

    function extension(name) {
        return /\.([a-z\d]+)$/i.exec(String(name).trim())?.[1].toLowerCase() || "";
    }

    function kindFor(name) {
        return kinds.get(extension(name));
    }

    return {
        kindFor,
        keepOriginal: name => Boolean(kindFor(name)) && !ordinaryImages.has(extension(name)),
        extensions: [...kinds.keys()].map(value => "." + value).join(","),
        maxFileBytes: 50 * 1024 * 1024
    };
});
