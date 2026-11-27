//! Sealed files for labels, holdout and score code (vault/<name>/*.enc).
//! AES-256-GCM, file = 12-byte nonce + ciphertext. Key lives in the Keychain (app side).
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
