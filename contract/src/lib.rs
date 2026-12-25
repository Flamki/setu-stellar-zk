#![no_std]

extern crate alloc;

use soroban_sdk::{
    contract, contractimpl, symbol_short, token, vec, Address, Bytes, BytesN, Env, String, Symbol,
    Vec,
};

use lean_imt::{LeanIMT, TREE_DEPTH_KEY, TREE_LEAVES_KEY, TREE_ROOT_KEY};
use zk::{Groth16Verifier, Proof, PublicSignals, VerificationKey};

#[cfg(test)]
mod test;

// Setu additive feature: on-chain selective-disclosure receipt verification.
mod disclosure;

use soroban_sdk::contracterror;

// Contract errors
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NullifierUsed = 1,
    InsufficientBalance = 2,
    CoinOwnershipProofFailed = 3,
    OnlyAdmin = 4,
    TreeAtCapacity = 5,
    AssociationRootMismatch = 6,
    DuplicateCommitment = 7,
}

// Error messages for Vec<String> returns (legacy compatibility)
pub const ERROR_NULLIFIER_USED: &str = "Nullifier already used";
pub const ERROR_INSUFFICIENT_BALANCE: &str = "Insufficient balance";
pub const ERROR_COIN_OWNERSHIP_PROOF: &str = "Couldn't verify coin ownership proof";
pub const ERROR_WITHDRAW_SUCCESS: &str = "Withdrawal successful";
pub const ERROR_ONLY_ADMIN: &str = "Only the admin can set association root";
pub const ERROR_DENOMINATION_MISMATCH: &str = "Withdrawn value does not match pool denomination";
pub const SUCCESS_ASSOCIATION_ROOT_SET: &str = "Association root set successfully";

const TREE_DEPTH: u32 = 20;

// Storage keys
const NULL_KEY: Symbol = symbol_short!("null");
const VK_KEY: Symbol = symbol_short!("vk");

/// Domain tags for the verification-key commitments. The tag is hashed in front
/// of the key bytes, so the same key installed in two different slots yields two
/// different commitments: a withdrawal-key commitment can never be confused with
/// a disclosure-key commitment, even when the key bytes are identical.
pub(crate) const VK_COMMITMENT_DOMAIN: &[u8] = b"setu:vk-commitment:v1";
pub(crate) const DVK_COMMITMENT_DOMAIN: &[u8] = b"setu:dvk-commitment:v1";
const TOKEN_KEY: Symbol = symbol_short!("token");
const ASSOCIATION_ROOT_KEY: Symbol = symbol_short!("assoc");
const ADMIN_KEY: Symbol = symbol_short!("admin");

const DENOMINATION_KEY: Symbol = symbol_short!("denom");

/// Default pool denomination, in the smallest unit of the configured token.
///
/// Pools deployed before the denomination became a constructor argument hold
/// no stored value and use this one, so their behaviour is unchanged. It is a
/// raw base-unit amount, not a currency amount: for a 7-decimal Stellar asset
/// (the native XLM contract, for example) `1_000_000_000` is 100 units, not 1.
pub const DEFAULT_DENOMINATION: i128 = 1_000_000_000;

/// The pool denomination as a 32-byte big-endian field element, the encoding
/// the proof's `withdrawnValue` public signal is compared against.
fn denomination_scalar_bytes(env: &Env, denomination: i128) -> BytesN<32> {
    let mut bytes = [0u8; 32];
    bytes[16..].copy_from_slice(&(denomination as u128).to_be_bytes());
    BytesN::from_array(env, &bytes)
}

/// `sha256(domain || vk_bytes)` over the exact bytes held in storage.
///
/// A commitment is a *fingerprint*, not a proof of correctness: it lets an
/// auditor compare the installed key against a repo artifact without trusting
/// this contract's storage, and it reveals nothing the key bytes do not already
/// imply. Collision resistance of SHA-256 means two different keys can never
/// share a commitment, and the domain tag means two different slots can never
/// share one either.
pub(crate) fn vk_commitment(env: &Env, domain: &[u8], vk_bytes: &Bytes) -> BytesN<32> {
    let mut preimage = Bytes::from_slice(env, domain);
    preimage.append(vk_bytes);
    env.crypto().sha256(&preimage).to_bytes()
}

#[contract]
pub struct PrivacyPoolsContract;

#[contractimpl]
impl PrivacyPoolsContract {
    /// Creates a pool that accepts and pays out exactly one fixed denomination.
    ///
    /// # Arguments
    ///
    /// * `vk_bytes` - The withdrawal verification key
    /// * `token_address` - The token the pool holds
    /// * `admin` - The address allowed to set the association root
    /// * `denomination` - The amount, in the token's smallest unit, that every
    ///   deposit pays in and every withdrawal pays out. It must be positive and
    ///   is fixed for the life of the pool. Use [`DEFAULT_DENOMINATION`] to keep
    ///   the original behaviour. Deploying one pool per denomination is how a
    ///   deployment offers several; each pool is a separate anonymity set (see
    ///   `docs/denominations.md`).
    ///
    /// # Panics
    ///
    /// Panics (so the deployment fails) if `denomination` is zero or negative.
    pub fn __constructor(
        env: &Env,
        vk_bytes: Bytes,
        token_address: Address,
        admin: Address,
        denomination: i128,
    ) {
        if denomination <= 0 {
            panic!("Denomination must be positive");
        }
        env.storage()
            .instance()
            .set(&DENOMINATION_KEY, &denomination);

        // Store the admin
        env.storage().instance().set(&ADMIN_KEY, &admin);

        env.storage().instance().set(&VK_KEY, &vk_bytes);
        env.storage().instance().set(&TOKEN_KEY, &token_address);

        // Initialize empty merkle tree with fixed depth
        let tree = LeanIMT::new(env, TREE_DEPTH);
        let (leaves, depth, root) = tree.to_storage();
        env.storage().instance().set(&TREE_LEAVES_KEY, &leaves);
        env.storage().instance().set(&TREE_DEPTH_KEY, &depth);
        env.storage().instance().set(&TREE_ROOT_KEY, &root);
    }

    /// Stores a commitment in the merkle tree and updates the tree state
    ///
    /// # Arguments
    /// * `env` - The Soroban environment
    /// * `commitment` - The commitment to store
    ///
    /// # Returns
    /// * A Result containing a tuple of (updated_merkle_root, leaf_index) after insertion
    fn store_commitment(env: &Env, commitment: BytesN<32>) -> Result<(BytesN<32>, u32), Error> {
        // Load current tree state
        let leaves: Vec<BytesN<32>> = env
            .storage()
            .instance()
            .get(&TREE_LEAVES_KEY)
            .unwrap_or(vec![&env]);
        let depth: u32 = env.storage().instance().get(&TREE_DEPTH_KEY).unwrap_or(0);
        let root: BytesN<32> = env
            .storage()
            .instance()
            .get(&TREE_ROOT_KEY)
            .unwrap_or(BytesN::from_array(&env, &[0u8; 32]));

        if leaves.contains(&commitment) {
            return Err(Error::DuplicateCommitment);
        }

        // Create tree and insert new commitment
        let mut tree = LeanIMT::from_storage(env, leaves, depth, root);
        tree.insert(commitment).map_err(|_| Error::TreeAtCapacity)?;

        // Get the leaf index (it's the last leaf in the tree)
        let leaf_index = tree.get_leaf_count() - 1;

        // Store updated tree state
        let (new_leaves, new_depth, new_root) = tree.to_storage();
        env.storage().instance().set(&TREE_LEAVES_KEY, &new_leaves);
        env.storage().instance().set(&TREE_DEPTH_KEY, &new_depth);
        env.storage().instance().set(&TREE_ROOT_KEY, &new_root);

        Ok((new_root, leaf_index))
    }

    /// Deposits funds into the privacy pool and stores a commitment in the merkle tree.
    ///
    /// This function allows a user to deposit the pool's fixed denomination of the configured token into the privacy pool
    /// while providing a cryptographic commitment that will be used for zero-knowledge proof
    /// verification during withdrawal.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban environment
    /// * `from` - The address of the depositor (must be authenticated)
    /// * `commitment` - A 32-byte cryptographic commitment that will be used to prove
    ///                 ownership during withdrawal without revealing the actual coin details
    ///
    /// # Returns
    ///
    /// * The leaf index where the commitment was stored in the merkle tree
    ///
    /// # Security
    ///
    /// * Requires authentication from the `from` address
    /// * Rejects commitments already present in this pool before transferring tokens
    /// * The commitment is stored in a merkle tree for efficient inclusion proofs
    /// * Transfers exactly the pool denomination (`get_denomination`) of the configured token from the depositor to the contract
    ///
    /// # Storage
    ///
    /// * Updates the merkle tree with the new commitment
    /// * Transfers the asset from the depositor to the contract
    pub fn deposit(env: &Env, from: Address, commitment: BytesN<32>) -> Result<u32, Error> {
        from.require_auth();

        // Validate and store the commitment before making the external token call.
        // Soroban rolls back this state update if the transfer fails.
        let (_, leaf_index) = Self::store_commitment(env, commitment)?;

        // Get the stored token address
        let token_address: Address = env.storage().instance().get(&TOKEN_KEY).unwrap();

        // Create token client and transfer from depositor to contract
        let token_client = token::Client::new(env, &token_address);
        let amount = Self::denomination(env);
        token_client.transfer(&from, &env.current_contract_address(), &amount);

        Ok(leaf_index)
    }

    /// Withdraws funds from the privacy pool using a zero-knowledge proof.
    ///
    /// This function allows a user to withdraw the pool's fixed denomination of the configured token from the privacy pool
    /// by providing a cryptographic proof that proves ownership of a previously deposited
    /// commitment without revealing which specific commitment it corresponds to.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban environment
    /// * `to` - The address of the recipient (must be authenticated)
    /// * `proof_bytes` - The serialized zero-knowledge proof proving ownership of a
    ///                   commitment without revealing the commitment itself
    /// * `pub_signals_bytes` - The serialized public signals associated with the proof
    ///
    /// # Returns
    ///
    /// Returns a vector containing status messages:
    /// * Empty vector `[]` on successful withdrawal (a `withdraw` event is emitted)
    /// * `["Nullifier already used"]` if the nullifier has been used before
    /// * `["Couldn't verify coin ownership proof"]` if the zero-knowledge proof verification fails
    /// * `["Insufficient balance"]` if the contract doesn't have enough funds
    /// * `["Withdrawn value does not match pool denomination"]` if the proof's
    ///   `withdrawnValue` public signal is not exactly the pool denomination
    ///
    /// # Security
    ///
    /// * Requires authentication from the `to` address
    /// * Verifies that the nullifier hasn't been used before (prevents double-spending)
    /// * Validates the zero-knowledge proof using Groth16 verification
    /// * Requires the proof's `withdrawnValue` public signal to equal the pool denomination
    /// * Transfers exactly the pool denomination of the configured token from the contract to the recipient
    ///
    /// # Storage
    ///
    /// * Adds the nullifier to the used nullifiers list to prevent reuse
    /// * Transfers the asset from the contract to the recipient
    ///
    /// # Privacy
    ///
    /// * The withdrawal doesn't reveal which specific commitment is being spent
    /// * The nullifier ensures the same commitment cannot be spent twice
    /// * The zero-knowledge proof proves ownership without revealing the commitment details
    /// * A `withdraw` event is emitted with the nullifier hash. The nullifier is
    ///   already part of the proof's public signals and stored on-chain, so this
    ///   event adds no new linkability beyond the protocol's existing data.
    pub fn withdraw(
        env: &Env,
        to: Address,
        proof_bytes: Bytes,
        pub_signals_bytes: Bytes,
    ) -> Vec<String> {
        to.require_auth();

        // Require association root to be set before any withdrawal
        if !Self::has_association_set(env) {
            panic!("Association root must be set before withdrawal");
        }

        // Get the stored token address
        let token_address: Address = env.storage().instance().get(&TOKEN_KEY).unwrap();

        // Check contract balance before updating state
        let token_client = token::Client::new(env, &token_address);
        let contract_balance = token_client.balance(&env.current_contract_address());
        let amount = Self::denomination(env);
        if contract_balance < amount {
            return vec![env, String::from_str(env, ERROR_INSUFFICIENT_BALANCE)];
        }

        let vk_bytes: Bytes = env.storage().instance().get(&VK_KEY).unwrap();
        let vk = VerificationKey::from_bytes(env, &vk_bytes).unwrap();
        let proof = match Proof::from_bytes(env, &proof_bytes) {
            Ok(p) => p,
            Err(_) => return vec![env, String::from_str(env, ERROR_COIN_OWNERSHIP_PROOF)],
        };
        let pub_signals = match PublicSignals::from_bytes(env, &pub_signals_bytes) {
            Ok(p) => p,
            Err(_) => return vec![env, String::from_str(env, ERROR_COIN_OWNERSHIP_PROOF)],
        };

        if pub_signals.pub_signals.len() != 4 {
            return vec![env, String::from_str(env, ERROR_COIN_OWNERSHIP_PROOF)];
        }

        // Extract public signals: [nullifierHash, withdrawnValue, stateRoot, associationRoot]
        let nullifier_hash = &pub_signals.pub_signals.get(0).unwrap();
        let withdrawn_value = &pub_signals.pub_signals.get(1).unwrap();
        let proof_root = &pub_signals.pub_signals.get(2).unwrap();
        let proof_association_root = &pub_signals.pub_signals.get(3).unwrap();

        // The proof must claim exactly this pool's denomination. The circuit only
        // bounds the withdrawn value by the note value, so without this check the
        // public signal would carry no meaning the contract relies on.
        if withdrawn_value.to_bytes() != denomination_scalar_bytes(env, amount) {
            return vec![env, String::from_str(env, ERROR_DENOMINATION_MISMATCH)];
        }

        // Verify association set root matches the proof
        let stored_association_root = Self::get_association_root(env);
        let proof_association_root_bytes = proof_association_root.to_bytes();

        if stored_association_root != proof_association_root_bytes {
            return vec![env, String::from_str(env, "Association set root mismatch")];
        }

        // Check if nullifier has been used before
        let mut nullifiers: Vec<BytesN<32>> =
            env.storage().instance().get(&NULL_KEY).unwrap_or(vec![env]);

        let nullifier = nullifier_hash.to_bytes();

        if nullifiers.contains(&nullifier) {
            return vec![env, String::from_str(env, ERROR_NULLIFIER_USED)];
        }

        // Verify state root matches
        let state_root: BytesN<32> = env
            .storage()
            .instance()
            .get(&TREE_ROOT_KEY)
            .unwrap_or(BytesN::from_array(&env, &[0u8; 32]));

        let proof_root_bytes = proof_root.to_bytes();

        if state_root != proof_root_bytes {
            return vec![env, String::from_str(env, ERROR_COIN_OWNERSHIP_PROOF)];
        }

        // Verify the zero-knowledge proof
        let res = Groth16Verifier::verify_proof(env, vk, proof, &pub_signals.pub_signals);
        if res.is_err() || !res.unwrap() {
            return vec![env, String::from_str(env, ERROR_COIN_OWNERSHIP_PROOF)];
        }

        // Add nullifier to used nullifiers only after all checks pass
        nullifiers.push_back(nullifier.clone());
        env.storage().instance().set(&NULL_KEY, &nullifiers);

        // Transfer the asset from the contract to the recipient
        token_client.transfer(&env.current_contract_address(), &to, &amount);

        // Emit a withdraw event with the nullifier hash as public metadata.
        // Privacy tradeoff: the nullifier is already revealed in the proof public
        // signals and stored in the nullifier set, so this event adds no new linkability.
        env.events()
            .publish((symbol_short!("withdraw"),), nullifier);

        vec![env]
    }

    /// Gets the pool's fixed denomination, in the smallest unit of the token.
    ///
    /// Every deposit pays in exactly this amount and every withdrawal pays out
    /// exactly this amount. It is set by the constructor and never changes.
    /// Pools created before the denomination was configurable report
    /// [`DEFAULT_DENOMINATION`].
    pub fn get_denomination(env: &Env) -> i128 {
        Self::denomination(env)
    }

    fn denomination(env: &Env) -> i128 {
        env.storage()
            .instance()
            .get(&DENOMINATION_KEY)
            .unwrap_or(DEFAULT_DENOMINATION)
    }

    /// Gets the current merkle root of the commitment tree
    pub fn get_merkle_root(env: &Env) -> BytesN<32> {
        env.storage()
            .instance()
            .get(&TREE_ROOT_KEY)
            .unwrap_or(BytesN::from_array(&env, &[0u8; 32]))
    }

    /// Gets the current depth of the merkle tree
    pub fn get_merkle_depth(env: &Env) -> u32 {
        env.storage().instance().get(&TREE_DEPTH_KEY).unwrap_or(0)
    }

    /// Gets the number of commitments (leaves) in the merkle tree
    pub fn get_commitment_count(env: &Env) -> u32 {
        let leaves: Vec<BytesN<32>> = env
            .storage()
            .instance()
            .get(&TREE_LEAVES_KEY)
            .unwrap_or(vec![&env]);
        leaves.len() as u32
    }

    /// Gets all commitments (leaves) in the merkle tree
    pub fn get_commitments(env: &Env) -> Vec<BytesN<32>> {
        env.storage()
            .instance()
            .get(&TREE_LEAVES_KEY)
            .unwrap_or(vec![env])
    }

    pub fn get_nullifiers(env: &Env) -> Vec<BytesN<32>> {
        env.storage().instance().get(&NULL_KEY).unwrap_or(vec![env])
    }

    /// Gets the balance of the configured token held by the contract
    pub fn get_balance(env: &Env) -> i128 {
        let token_address: Address = env.storage().instance().get(&TOKEN_KEY).unwrap();
        let token_client = token::Client::new(env, &token_address);
        token_client.balance(&env.current_contract_address())
    }

    /// Validates that the caller is the admin
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban environment
    /// * `caller` - The address to validate as admin
    ///
    /// # Returns
    ///
    /// * `true` if the caller is the admin, `false` otherwise
    fn is_admin(env: &Env, caller: &Address) -> bool {
        let admin: Address = env.storage().instance().get(&ADMIN_KEY).unwrap();
        *caller == admin
    }

    /// Sets the association set root for compliance verification
    ///
    /// This function allows the admin to update the association set root,
    /// which is used to verify that withdrawals are associated with approved
    /// subsets of deposits for compliance purposes.
    ///
    /// # Arguments
    ///
    /// * `env` - The Soroban environment
    /// * `caller` - The address of the caller (must be authenticated and be the admin)
    /// * `association_root` - The new association set root (32-byte hash)
    ///
    /// # Returns
    ///
    /// Returns a vector containing status messages:
    /// * `["Association root set successfully"]` on successful update
    /// * `["Only the admin can set association root"]` if the caller is not the admin
    ///
    /// # Security
    ///
    /// * Requires authentication from the caller
    /// * Only the contract deployer (admin) can update association sets
    pub fn set_association_root(
        env: &Env,
        caller: Address,
        association_root: BytesN<32>,
    ) -> Vec<String> {
        caller.require_auth();

        // Verify that the caller is actually the admin
        if !Self::is_admin(env, &caller) {
            return vec![env, String::from_str(env, ERROR_ONLY_ADMIN)];
        }

        env.storage()
            .instance()
            .set(&ASSOCIATION_ROOT_KEY, &association_root);
        vec![env, String::from_str(env, SUCCESS_ASSOCIATION_ROOT_SET)]
    }

    /// Gets the current association set root
    ///
    /// # Returns
    ///
    /// * The current association set root, or zero bytes if not set
    pub fn get_association_root(env: &Env) -> BytesN<32> {
        env.storage()
            .instance()
            .get(&ASSOCIATION_ROOT_KEY)
            .unwrap_or(BytesN::from_array(&env, &[0u8; 32]))
    }

    /// Checks if an association set is currently configured
    ///
    /// # Returns
    ///
    /// * `true` if an association set root is configured, `false` otherwise
    pub fn has_association_set(env: &Env) -> bool {
        let association_root = Self::get_association_root(env);
        let zero_root = BytesN::from_array(&env, &[0u8; 32]);
        association_root != zero_root
    }

    /// Gets the admin address (the contract deployer)
    ///
    /// # Returns
    ///
    /// * The address of the admin (contract deployer)
    pub fn get_admin(env: &Env) -> Address {
        env.storage().instance().get(&ADMIN_KEY).unwrap()
    }

    /// Compact commitment over the **withdrawal** verification key installed by
    /// `__constructor`: `sha256("setu:vk-commitment:v1" || vk_bytes)`.
    ///
    /// An auditor recomputes the same 32 bytes locally from the repo's
    /// `vk.json` / circuit artifact and compares them with this value (see
    /// `docs/vk-commitments.md`). Returns `None` when no key is installed.
    ///
    /// PRIVACY: the commitment is a hash, so publishing or reading it reveals
    /// nothing about the key beyond its identity.
    pub fn get_vk_commitment(env: &Env) -> Option<BytesN<32>> {
        env.storage()
            .instance()
            .get::<Symbol, Bytes>(&VK_KEY)
            .map(|vk_bytes| vk_commitment(env, VK_COMMITMENT_DOMAIN, &vk_bytes))
    }
}
