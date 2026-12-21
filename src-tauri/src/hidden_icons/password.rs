//! The icon snapshot keeps its original hidden flags. Only this module reads
//! or writes the salted PHC string, outside frontend-accessible settings.
use argon2::{
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use rand_core::OsRng;
use std::{fs, io::ErrorKind, path::Path, sync::Mutex};

pub(super) const REQUIRED: &str = "hidden_password_required";
const INVALID: &str = "hidden_password_invalid";
const FORMAT: &str = "hidden_password_format";
const STORAGE: &str = "hidden_password_unavailable";
static PASSWORD_WRITE: Mutex<()> = Mutex::new(());

fn load(path: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(path) {
        Ok(encoded) => {
            let hash = PasswordHash::new(&encoded).map_err(|_| STORAGE)?;
            if hash.algorithm.as_str() != "argon2id" || hash.hash.is_none() || hash.salt.is_none() {
                return Err(STORAGE.into());
            }
            Ok(Some(encoded))
        }
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(_) => Err(STORAGE.into()),
    }
}

pub(super) fn configured(path: &Path) -> Result<bool, String> {
    Ok(load(path)?.is_some())
}

pub(super) fn require(path: &Path) -> Result<(), String> {
    configured(path)?
        .then_some(())
        .ok_or_else(|| REQUIRED.into())
}

fn verify(encoded: &str, password: &str) -> Result<(), String> {
    let hash = PasswordHash::new(encoded).map_err(|_| STORAGE)?;
    Argon2::default()
        .verify_password(password.as_bytes(), &hash)
        .map_err(|_| INVALID.into())
}

fn validate_pin(password: &str) -> Result<(), String> {
    if password.len() == 6 && password.bytes().all(|byte| byte.is_ascii_digit()) {
        Ok(())
    } else {
        Err(FORMAT.into())
    }
}

pub(super) fn authenticate(path: &Path, password: &str) -> Result<(), String> {
    validate_pin(password)?;
    let encoded = load(path)?.ok_or(REQUIRED)?;
    verify(&encoded, password)
}

pub(super) fn set(path: &Path, current: Option<&str>, password: &str) -> Result<(), String> {
    validate_pin(password)?;
    // Serialize the check and replacement, including concurrent first setup.
    let _guard = PASSWORD_WRITE.lock().map_err(|_| STORAGE)?;
    match (load(path)?, current) {
        // Only a change may verify a legacy password. Its exact bytes matter.
        (Some(encoded), Some(old)) => verify(&encoded, old)?,
        (Some(_), None) => return Err(INVALID.into()),
        (None, Some(_)) => return Err(REQUIRED.into()),
        (None, None) => {}
    }
    let salt = SaltString::generate(&mut OsRng);
    let encoded = Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map_err(|_| STORAGE)?
        .to_string();
    let temp = path.with_extension(uuid::Uuid::new_v4().to_string());
    fs::write(&temp, encoded)
        .and_then(|_| fs::rename(&temp, path))
        .map_err(|_| {
            let _ = fs::remove_file(temp);
            STORAGE.to_owned()
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_pins_never_create_a_password_file() {
        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        for invalid in [
            "",
            "  ",
            "12345",
            "1234567",
            "12345a",
            "１２３４５６",
            "0 1234",
            " 01234",
            "001234\n",
        ] {
            assert_eq!(set(&path, None, invalid).unwrap_err(), FORMAT);
            assert!(!path.exists());
        }
    }

    #[test]
    fn setup_hide_verify_and_change_only_persist_salted_hashes() {
        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let first = "001234";
        let next = "000000";
        assert_eq!(require(&path).unwrap_err(), REQUIRED);
        assert_eq!(authenticate(&path, first).unwrap_err(), REQUIRED);
        set(&path, None, first).unwrap();
        require(&path).unwrap();
        let before = fs::read_to_string(&path).unwrap();
        assert!(before.starts_with("$argon2id$"));
        authenticate(&path, first).unwrap();
        assert_eq!(authenticate(&path, next).unwrap_err(), INVALID);
        assert_eq!(set(&path, None, next).unwrap_err(), INVALID);
        assert_eq!(set(&path, Some(next), next).unwrap_err(), INVALID);
        assert_eq!(set(&path, Some(first), "1234567").unwrap_err(), FORMAT);
        assert!(fs::read_to_string(&path).unwrap() == before);
        set(&path, Some(first), next).unwrap();
        let after = fs::read_to_string(&path).unwrap();
        assert_ne!(
            PasswordHash::new(&before).unwrap().salt,
            PasswordHash::new(&after).unwrap().salt
        );
        assert_eq!(authenticate(&path, first).unwrap_err(), INVALID);
        authenticate(&path, next).unwrap();
        fs::write(&path, "invalid").unwrap();
        assert!(set(&path, None, first).is_err());
        assert!(require(&path).is_err());
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn legacy_password_can_only_be_used_to_change_to_a_pin() {
        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let old = format!(" 旧{} ", uuid::Uuid::new_v4());
        let hash = Argon2::default()
            .hash_password(old.as_bytes(), &SaltString::generate(&mut OsRng))
            .unwrap()
            .to_string();
        fs::write(&path, &hash).unwrap();
        let pin = "003210";
        assert_eq!(authenticate(&path, &old).unwrap_err(), FORMAT);
        assert_eq!(set(&path, Some(old.trim()), pin).unwrap_err(), INVALID);
        assert_eq!(set(&path, Some(&old), "123").unwrap_err(), FORMAT);
        assert!(fs::read_to_string(&path).unwrap() == hash);
        set(&path, Some(&old), pin).unwrap();
        authenticate(&path, pin).unwrap();
        assert_eq!(set(&path, Some(&old), pin).unwrap_err(), INVALID);
        fs::remove_file(path).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn failed_replacement_preserves_the_previous_password() {
        use std::os::windows::fs::OpenOptionsExt;

        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let first = "001234";
        let next = "012345";
        set(&path, None, first).unwrap();
        // Allow the credential read but deny replacement until the handle closes.
        let handle = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&path)
            .unwrap();
        assert_eq!(set(&path, Some(first), next).unwrap_err(), STORAGE);
        drop(handle);
        authenticate(&path, first).unwrap();
        set(&path, Some(first), next).unwrap();
        authenticate(&path, next).unwrap();
        fs::remove_file(path).unwrap();
    }
}
