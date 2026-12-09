param([Parameter(Mandatory)][string]$ScoreDirectory)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Read-ScoreElement([System.Xml.XmlElement]$Element) {
    $attributes = @{}
    foreach ($attribute in $Element.PSBase.Attributes) {
        $attributes[$attribute.PSBase.Name] = $attribute.PSBase.Value
    }
    $children = @(
        foreach ($child in $Element.PSBase.ChildNodes) {
            if ($child -is [System.Xml.XmlElement]) { Read-ScoreElement $child }
        }
    )
    return @{ tagName = $Element.PSBase.Name; attributes = $attributes; textContent = $Element.PSBase.InnerText; childNodes = $children }
}

while ($name = [Console]::ReadLine()) {
    if ($name -cnotmatch '^[a-z0-9]+(?:-[a-z0-9]+)*\.mscz$') { throw "Invalid score filename: $name" }
    $file = Join-Path $ScoreDirectory $name
    $archive = [IO.Compression.ZipFile]::OpenRead($file)
    try {
        $entry = $archive.Entries | Where-Object FullName -Like '*.mscx' | Select-Object -First 1
        if (!$entry -or $entry.Length -gt 25MB) { throw "Invalid MuseScore archive: $name" }
        $settings = [Xml.XmlReaderSettings]::new()
        $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
        $reader = [Xml.XmlReader]::Create($entry.Open(), $settings)
        try {
            $document = [Xml.XmlDocument]::new()
            $document.XmlResolver = $null
            $document.Load($reader)
        } finally { $reader.Dispose() }
        $tree = Read-ScoreElement $document.DocumentElement
        [Console]::WriteLine((ConvertTo-Json $tree -Depth 100 -Compress))
    } finally { $archive.Dispose() }
}
