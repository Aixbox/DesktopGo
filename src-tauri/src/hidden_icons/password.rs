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

pub(super) fn authenticate(path: &Path, password: &str) -> Result<(), String> {
    let encoded = load(path)?.ok_or(REQUIRED)?;
    verify(&encoded, password)
}

pub(super) fn set(path: &Path, current: Option<&str>, password: &str) -> Result<(), String> {
    if password.trim().is_empty() {
        return Err("hidden_password_empty".into());
    }
    // Serialize the check and replacement, including concurrent first setup.
    let _guard = PASSWORD_WRITE.lock().map_err(|_| STORAGE)?;
    match (load(path)?, current) {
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
    fn setup_hide_verify_and_change_only_persist_salted_hashes() {
        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let first = uuid::Uuid::new_v4().to_string();
        let next = uuid::Uuid::new_v4().to_string();
        assert_eq!(require(&path).unwrap_err(), REQUIRED);
        assert_eq!(authenticate(&path, &first).unwrap_err(), REQUIRED);
        assert!(set(&path, None, "  ").is_err());
        set(&path, None, &first).unwrap();
        require(&path).unwrap();
        let before = fs::read_to_string(&path).unwrap();
        assert!(before.starts_with("$argon2id$"));
        assert!(!before.contains(&first));
        assert_eq!(authenticate(&path, &next).unwrap_err(), INVALID);
        assert_eq!(set(&path, None, &next).unwrap_err(), INVALID);
        assert_eq!(set(&path, Some(&next), &next).unwrap_err(), INVALID);
        assert_eq!(fs::read_to_string(&path).unwrap(), before);
        set(&path, Some(&first), &next).unwrap();
        let after = fs::read_to_string(&path).unwrap();
        assert_ne!(
            PasswordHash::new(&before).unwrap().salt,
            PasswordHash::new(&after).unwrap().salt
        );
        assert!(!after.contains(&next));
        assert_eq!(authenticate(&path, &first).unwrap_err(), INVALID);
        authenticate(&path, &next).unwrap();
        fs::write(&path, "invalid").unwrap();
        assert!(set(&path, None, &first).is_err());
        assert!(require(&path).is_err());
        fs::remove_file(path).unwrap();
    }
}
