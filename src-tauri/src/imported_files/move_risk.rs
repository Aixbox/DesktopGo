pub(super) const APPROVED_STANDALONE_EXTENSIONS: &[&str] = &[
    "pps",
    "pot",
    "xlt",
    "one",
    "vsd",
    "vsdx",
    "pub",
    "ott",
    "fodt",
    "fods",
    "otp",
    "ots",
    "odg",
    "otg",
    "odf",
    "odm",
    "odb",
    "sxw",
    "stw",
    "sxc",
    "stc",
    "sxi",
    "sti",
    "sxd",
    "std",
    "sxm",
    "epub",
    "djvu",
    "dvi",
    "ps",
    "tex",
    "bib",
    "log",
    "nfo",
    "cfg",
    "ini",
    "conf",
    "properties",
    "yaml",
    "yml",
    "toml",
    "json",
    "xml",
    "xsd",
    "xsl",
    "xslt",
    "svg",
    "mht",
    "tif",
    "tiff",
    "avif",
    "heic",
    "heif",
    "jp2",
    "j2k",
    "jxl",
    "ppm",
    "pgm",
    "pbm",
    "pnm",
    "tga",
    "pcx",
    "ico",
    "icns",
    "dds",
    "exr",
    "hdr",
    "ai",
    "eps",
    "otf",
    "ttf",
    "ttc",
    "woff",
    "woff2",
    "pfb",
    "pfa",
    "afm",
    "acfm",
    "amfm",
    "pfm",
    "bdf",
    "pcf",
    "sfd",
    "gpl",
    "ase",
    "acb",
    "icc",
    "icm",
    "flac",
    "ogg",
    "oga",
    "opus",
    "m4a",
    "aac",
    "aiff",
    "aif",
    "aifc",
    "wma",
    "ape",
    "wv",
    "mpc",
    "mid",
    "midi",
    "kar",
    "mov",
    "qt",
    "m4v",
    "webm",
    "avi",
    "wmv",
    "mpg",
    "mpeg",
    "m2v",
    "mts",
    "m2ts",
    "ts",
    "mxf",
    "vob",
    "ogv",
    "3gp",
    "3g2",
    "asf",
    "flv",
    "f4v",
    "srt",
    "vtt",
    "ass",
    "ssa",
    "sub",
    "sbv",
    "smi",
    "sami",
    "dng",
    "cr2",
    "cr3",
    "nef",
    "nrw",
    "arw",
    "srf",
    "sr2",
    "raf",
    "orf",
    "rw2",
    "pef",
    "ptx",
    "x3f",
    "3fr",
    "fff",
    "iiq",
    "kdc",
    "dcr",
    "mos",
    "mrw",
    "rwl",
    "erf",
    "mef",
    "cap",
    "eip",
    "7z",
    "zip",
    "tar",
    "gz",
    "tgz",
    "bz2",
    "tbz",
    "tbz2",
    "xz",
    "txz",
    "zst",
    "zstd",
    "lz4",
    "lz",
    "lzip",
    "lzma",
    "br",
    "cab",
    "arj",
    "lzh",
    "lha",
    "ace",
    "arc",
    "zoo",
    "sit",
    "sitx",
    "sea",
    "hqx",
    "bin",
    "uu",
    "uue",
    "xxe",
    "yenc",
    "par2",
    "sfv",
    "crc",
    "md5",
    "sha1",
    "sha256",
    "sha512",
    "eml",
    "msg",
    "vcf",
    "ics",
];

pub(super) fn move_risk(is_directory: bool, extension: &str) -> (bool, &'static str) {
    if is_directory {
        return (true, "directory");
    }
    if matches!(
        extension,
        "exe"
            | "com"
            | "msi"
            | "msp"
            | "bat"
            | "cmd"
            | "ps1"
            | "vbs"
            | "js"
            | "wsf"
            | "reg"
            | "scr"
            | "msix"
            | "appx"
            | "py"
            | "sh"
    ) {
        return (true, "program");
    }
    if matches!(
        extension,
        "lnk"
            | "url"
            | "doc"
            | "docx"
            | "docm"
            | "dot"
            | "dotx"
            | "dotm"
            | "xls"
            | "xlsx"
            | "xlsm"
            | "xlsb"
            | "xltx"
            | "xltm"
            | "ppt"
            | "pptx"
            | "pptm"
            | "ppsx"
            | "ppsm"
            | "potx"
            | "potm"
            | "odt"
            | "ods"
            | "odp"
            | "pdf"
            | "rtf"
            | "txt"
            | "md"
            | "csv"
            | "tsv"
            | "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "bmp"
            | "webp"
            | "mp3"
            | "wav"
            | "mp4"
            | "mkv"
    ) || APPROVED_STANDALONE_EXTENSIONS.contains(&extension)
    {
        return (false, "standalone");
    }
    (true, "relatedFiles")
}

