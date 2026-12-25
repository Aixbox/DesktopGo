//! Both generations of DesktopGo ZIPs use a single disk, no archive comment,
//! and a bounded manifest. Check the directory before allocating the ZIP index.
use super::model::*;
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
};
use zip::ZipArchive;

pub(super) const MANIFEST: &str = "manifest.json";

fn directory(file: &mut File) -> Result<(usize, u64)> {
    let end = file.seek(SeekFrom::End(-22))?;
    let mut footer = [0; 22];
    file.read_exact(&mut footer)?;
    if footer[..8] != *b"PK\x05\x06\0\0\0\0"
        || footer[8..10] != footer[10..12]
        || footer[20..] != [0, 0]
    {
        return Err(Error::Invalid);
    }
    let mut count = u16::from_le_bytes(footer[10..12].try_into().unwrap()) as u64;
    let mut size = u32::from_le_bytes(footer[12..16].try_into().unwrap()) as u64;
    let mut offset = u32::from_le_bytes(footer[16..20].try_into().unwrap()) as u64;
    let mut directory_end = end;
    // zip-rs writes a 56-byte ZIP64 end record and a 20-byte locator for
    // backups over 4 GiB or 65,535 entries. Small archives need neither.
    if offset + size != end {
        directory_end = end.checked_sub(76).ok_or(Error::Invalid)?;
        file.seek(SeekFrom::Start(directory_end))?;
        let mut records = [0; 76];
        file.read_exact(&mut records)?;
        if records[..4] != *b"PK\x06\x06"
            || records[4..12] != 44u64.to_le_bytes()
            || records[16..24] != [0; 8]
            || records[24..32] != records[32..40]
            || records[56..64] != *b"PK\x06\x07\0\0\0\0"
            || records[64..72] != directory_end.to_le_bytes()
            || records[72..76] != 1u32.to_le_bytes()
        {
            return Err(Error::Invalid);
        }
        count = u64::from_le_bytes(records[32..40].try_into().unwrap());
        size = u64::from_le_bytes(records[40..48].try_into().unwrap());
        offset = u64::from_le_bytes(records[48..56].try_into().unwrap());
    }
    if count > MAX_ENTRIES as u64 + 1 || size > MAX_JSON {
        return Err(Error::Limit);
    }
    if offset.checked_add(size) != Some(directory_end) {
        return Err(Error::Invalid);
    }
    Ok((count as usize, offset))
}

pub(super) fn open(mut file: File) -> Result<(ZipArchive<File>, Vec<u8>)> {
    let (count, offset) = directory(&mut file)?;
    let mut archive = ZipArchive::new(file.try_clone()?).map_err(|_| Error::Invalid)?;
    // zip-rs collapses duplicate names. Require the original count and verify
    // non-overlapping data ranges without quadratic scans on large libraries.
    if archive.len() != count
        || archive.offset() != 0
        || archive.central_directory_start() != offset
    {
        return Err(Error::Invalid);
    }
    let mut ranges = Vec::with_capacity(count);
    for i in 0..count {
        let entry = archive.by_index_raw(i).map_err(|_| Error::Invalid)?;
        let end = entry
            .data_start()
            .checked_add(entry.compressed_size())
            .ok_or(Error::Invalid)?;
        if end > offset || entry.header_start() >= entry.data_start() {
            return Err(Error::Invalid);
        }
        ranges.push((entry.header_start(), end));
        // unix_mode does not expose the Windows reparse attribute.
        let pos = entry
            .central_header_start()
            .checked_add(38)
            .ok_or(Error::Invalid)?;
        file.seek(SeekFrom::Start(pos))?;
        let mut attrs = [0; 4];
        file.read_exact(&mut attrs)?;
        if u32::from_le_bytes(attrs) & 0x400 != 0
            || entry.is_symlink()
            || entry.encrypted()
            || !matches!(
                entry.unix_mode().unwrap_or(0) & 0o170000,
                0 | 0o040000 | 0o100000
            )
        {
            return Err(Error::UnsafePath);
        }
    }
    ranges.sort_unstable();
    if ranges.windows(2).any(|pair| pair[0].1 > pair[1].0) {
        return Err(Error::Invalid);
    }
    let mut data = Vec::new();
    let f = archive.by_name(MANIFEST).map_err(|_| Error::Invalid)?;
    if f.size() > MAX_JSON || !f.is_file() || f.name_raw() != MANIFEST.as_bytes() {
        return Err(Error::Invalid);
    }
    f.take(MAX_JSON + 1).read_to_end(&mut data)?;
    if data.len() as u64 > MAX_JSON {
        return Err(Error::Limit);
    }
    Ok((archive, data))
}
