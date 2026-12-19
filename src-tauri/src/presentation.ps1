$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$app = $null
try {
    while ($null -ne ($line = [Console]::ReadLine())) {
        $job = ConvertFrom-Json -InputObject $line
        $deck = $null
        $slide = $null
        $security = $null
        $alerts = $null
        $result = 'failed'
        try {
            if ($null -eq $app) { $app = New-Object -ComObject PowerPoint.Application }
            $security = $app.AutomationSecurity
            $alerts = $app.DisplayAlerts
            $app.AutomationSecurity = 3
            $app.DisplayAlerts = 1
            $deck = $app.Presentations.Open($job.source, -1, 0, 0)
            $preview = 'opened'
            if ($deck.Slides.Count -gt 4) {
                try {
                    $slide = $deck.Slides.Item(1)
                    if (!$slide.SlideShowTransition.Hidden) {
                        $slide.Export($job.image, 'PNG', 1280)
                        $preview = 'slide'
                    }
                } catch {} # A missing first slide must not block the full export.
            }
            [Console]::WriteLine($preview)
            if ([Console]::ReadLine() -eq 'export') {
                $deck.SaveAs($job.output, 32)
                $result = 'done'
            } else { $result = 'cancelled' }
        } catch {
            $result = 'failed'
        } finally {
            if ($null -ne $slide) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($slide) }
            if ($null -ne $deck) {
                try { $deck.Close() } catch {}
                [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($deck)
            }
            if ($null -ne $security) { $app.AutomationSecurity = $security }
            if ($null -ne $alerts) { $app.DisplayAlerts = $alerts }
        }
        [Console]::WriteLine($result)
        if ($result -eq 'failed') { break }
    }
} finally {
    if ($null -ne $app) {
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app)
    }
}
