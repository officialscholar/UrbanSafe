# 安全日志：LOG_COLS + map + update/insert
$p='repo.rs'; $t=Get-Content $p -Raw
$t=$t.Replace("check_site, check_major, check_machine, check_violation, check_hazard, signer, ``\n     items_json, created_at, updated_at","check_site, check_major, check_machine, check_violation, check_hazard, signer, sig_off, ``\n     items_json, created_at, updated_at")
$t=$t.Replace("        signer: row.get(12)?,`n        items,","        signer: row.get(12)?,`n        sig_off: row.get(13)?,`n        items,")
$t=$t.Replace("    let items_json: String = row.get(13)?;","    let items_json: String = row.get(14)?;")
$t=$t.Replace("        created_at: row.get(14)?,`n        updated_at: row.get(15)?,","        created_at: row.get(15)?,`n        updated_at: row.get(16)?,")
$t | Set-Content $p -NoNewline
