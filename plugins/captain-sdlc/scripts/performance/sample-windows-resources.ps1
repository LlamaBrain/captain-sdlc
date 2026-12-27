$ErrorActionPreference = "Stop"
$OutputFile = $env:CAPTAIN_PROFILE_RESOURCES_FILE
$counters = @(
  '\Processor(_Total)\% Processor Time'
  '\System\Processor Queue Length'
  '\PhysicalDisk(*)\% Idle Time'
  '\PhysicalDisk(*)\Disk Bytes/sec'
)
Get-Counter -Counter $counters -SampleInterval 5 -Continuous | ForEach-Object {
  $measurements = [ordered]@{}
  foreach ($sample in $_.CounterSamples) {
    if ($sample.Status -ne 0) { continue }
    $counter = $sample.Path.Substring($sample.Path.IndexOf('\', 2) + 1)
    $measurements[$counter] = $sample.CookedValue
  }
  $record = [ordered]@{ utc = $_.Timestamp.ToUniversalTime().ToString('o'); counters = $measurements }
  Add-Content -LiteralPath $OutputFile -Value (ConvertTo-Json -InputObject $record -Compress) -Encoding ASCII
}
