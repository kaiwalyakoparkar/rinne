//! Sealed files for labels, holdout and score code (vault/<name>/*.enc).
//! AES-256-GCM, file = 12-byte nonce + ciphertext. The key is a file only the user can read (<home>/.vault-key, 0600);
//! the approval gate denies agents any read of it. No Keychain: an unsigned app's Keychain lock adds prompts, not safety.
//! v1 is unsigned (spec T6): this stops casual reads by an agent, not a determined one.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use anyhow::{anyhow, Result};

pub type VaultKey = [u8; 32];

/// Keys and nonces come from the OS random source (not fastrand, which is not cryptographic).
pub fn new_key() -> VaultKey {
    let mut k = [0u8; 32];
    getrandom::fill(&mut k).expect("OS random source");
    k
}

/// Read the vault key, creating it (owner-only) on first use. A damaged key is an error: replacing it would make
/// every sealed file unreadable.
pub fn load_or_create_key(path: &std::path::Path) -> Result<VaultKey> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    match std::fs::read(path) {
        Ok(b) => b.try_into().map_err(|_| anyhow!("vault key {} is damaged", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if let Some(d) = path.parent() {
                std::fs::create_dir_all(d)?;
            }
            let k = new_key();
            let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)?;
            f.write_all(&k)?;
            Ok(k)
        }
        Err(e) => Err(e.into()),
    }
}

pub fn seal(key: &VaultKey, plain: &[u8]) -> Result<Vec<u8>> {
    let mut nonce = [0u8; 12];
    getrandom::fill(&mut nonce).map_err(|e| anyhow!("vault: no randomness: {e}"))?;
    let c = Aes256Gcm::new(&Key::<Aes256Gcm>::from(*key));
    let mut out = nonce.to_vec();
    out.extend(c.encrypt(&Nonce::from(nonce), plain).map_err(|_| anyhow!("vault: seal failed"))?);
    Ok(out)
}

pub fn open(key: &VaultKey, sealed: &[u8]) -> Result<Vec<u8>> {
    if sealed.len() < 12 {
        return Err(anyhow!("vault: file too short"));
    }
    let c = Aes256Gcm::new(&Key::<Aes256Gcm>::from(*key));
    let nonce: [u8; 12] = sealed[..12].try_into()?;
    c.decrypt(&Nonce::from(nonce), &sealed[12..]).map_err(|_| anyhow!("vault: wrong key or damaged file"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seal_then_open_roundtrips() {
        let key = new_key();
        let sealed = seal(&key, b"labels").unwrap();
        assert!(!sealed.windows(6).any(|w| w == b"labels"), "plaintext must not appear");
        assert_eq!(open(&key, &sealed).unwrap(), b"labels");
    }

    #[test]
    fn key_file_is_created_once_owner_only_and_reused() {
        use std::os::unix::fs::PermissionsExt;
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join("Rinne/.vault-key");
        let a = load_or_create_key(&p).unwrap();
        assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(load_or_create_key(&p).unwrap(), a);
        std::fs::write(&p, b"short").unwrap();
        assert!(load_or_create_key(&p).is_err(), "a damaged key is an error, never silently replaced");
    }

    #[test]
    fn wrong_key_fails() {
        let sealed = seal(&new_key(), b"x").unwrap();
        assert!(open(&new_key(), &sealed).is_err());
    }

    #[test]
    fn same_input_seals_differently() {
        let key = new_key();
        assert_ne!(seal(&key, b"x").unwrap(), seal(&key, b"x").unwrap());
    }
}
