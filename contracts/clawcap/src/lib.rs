#![no_std]
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env, Vec,
};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub sac: Address,
    pub opener: Address,
    pub executor_a: Address,
    pub executor_b: Address,
    pub max_case_cap: i128,
    pub max_window_cap: i128,
    pub window_ledgers: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Case {
    pub case_id: BytesN<32>,
    pub target: Address,
    pub cap: i128,
    pub used: i128,
    pub opened_ledger: u32,
    pub expiry_ledger: u32,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum ClawCapError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidConfig = 3,
    InvalidAmount = 4,
    InvalidExpiry = 5,
    CaseAlreadyExists = 6,
    CaseNotFound = 7,
    CaseExpired = 8,
    ExceedsMaxCaseCap = 9,
    ExceedsWindowCap = 10,
    ExceedsCaseCap = 11,
}

#[contracttype]
enum DataKey {
    Config,
    Case(BytesN<32>),
    /// Cases opened for a target still inside the rolling window: (opened_ledger, cap).
    Window(Address),
}

#[contractevent(data_format = "vec")]
pub struct CaseOpened {
    #[topic]
    pub case_id: BytesN<32>,
    #[topic]
    pub target: Address,
    pub cap: i128,
    pub expiry_ledger: u32,
}

#[contractevent(data_format = "vec")]
pub struct ClawbackExecuted {
    #[topic]
    pub case_id: BytesN<32>,
    #[topic]
    pub target: Address,
    pub amount: i128,
    pub used: i128,
    pub cap: i128,
}

// ~30 days of 5 s ledgers: keeps config and cases readable by judges without restore.
const TTL_THRESHOLD: u32 = 17_280 * 7;
const TTL_EXTEND_TO: u32 = 17_280 * 30;

fn load_config(env: &Env) -> Result<Config, ClawCapError> {
    env.storage()
        .instance()
        .get(&DataKey::Config)
        .ok_or(ClawCapError::NotInitialized)
}

fn load_case(env: &Env, case_id: &BytesN<32>) -> Result<Case, ClawCapError> {
    env.storage()
        .persistent()
        .get(&DataKey::Case(case_id.clone()))
        .ok_or(ClawCapError::CaseNotFound)
}

fn save_case(env: &Env, case: &Case) {
    let key = DataKey::Case(case.case_id.clone());
    env.storage().persistent().set(&key, case);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

#[contract]
pub struct ClawCap;

#[contractimpl]
impl ClawCap {
    #[allow(clippy::too_many_arguments)]
    pub fn init(
        env: Env,
        sac: Address,
        opener: Address,
        executor_a: Address,
        executor_b: Address,
        max_case_cap: i128,
        max_window_cap: i128,
        window_ledgers: u32,
    ) -> Result<(), ClawCapError> {
        if env.storage().instance().has(&DataKey::Config) {
            return Err(ClawCapError::AlreadyInitialized);
        }
        if opener == executor_a
            || opener == executor_b
            || executor_a == executor_b
            || max_case_cap <= 0
            || max_window_cap < max_case_cap
            || window_ledgers == 0
        {
            return Err(ClawCapError::InvalidConfig);
        }
        let config = Config {
            sac,
            opener,
            executor_a,
            executor_b,
            max_case_cap,
            max_window_cap,
            window_ledgers,
        };
        env.storage().instance().set(&DataKey::Config, &config);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(())
    }

    pub fn open_case(
        env: Env,
        case_id: BytesN<32>,
        target: Address,
        cap: i128,
        expiry_ledger: u32,
    ) -> Result<Case, ClawCapError> {
        let config = load_config(&env)?;
        config.opener.require_auth();

        let now = env.ledger().sequence();
        if cap <= 0 {
            return Err(ClawCapError::InvalidAmount);
        }
        if cap > config.max_case_cap {
            return Err(ClawCapError::ExceedsMaxCaseCap);
        }
        if expiry_ledger <= now {
            return Err(ClawCapError::InvalidExpiry);
        }
        if env
            .storage()
            .persistent()
            .has(&DataKey::Case(case_id.clone()))
        {
            return Err(ClawCapError::CaseAlreadyExists);
        }

        // Rolling window per target: drop entries that left the window, then sum the rest.
        let window_key = DataKey::Window(target.clone());
        let previous: Vec<(u32, i128)> = env
            .storage()
            .persistent()
            .get(&window_key)
            .unwrap_or(Vec::new(&env));
        let mut live: Vec<(u32, i128)> = Vec::new(&env);
        let mut total = cap;
        for (opened, opened_cap) in previous.iter() {
            if opened.saturating_add(config.window_ledgers) > now {
                total = total
                    .checked_add(opened_cap)
                    .ok_or(ClawCapError::ExceedsWindowCap)?;
                live.push_back((opened, opened_cap));
            }
        }
        if total > config.max_window_cap {
            return Err(ClawCapError::ExceedsWindowCap);
        }
        live.push_back((now, cap));
        env.storage().persistent().set(&window_key, &live);
        env.storage()
            .persistent()
            .extend_ttl(&window_key, TTL_THRESHOLD, TTL_EXTEND_TO);

        let case = Case {
            case_id: case_id.clone(),
            target: target.clone(),
            cap,
            used: 0,
            opened_ledger: now,
            expiry_ledger,
        };
        save_case(&env, &case);
        CaseOpened {
            case_id,
            target,
            cap,
            expiry_ledger,
        }
        .publish(&env);
        Ok(case)
    }

    pub fn execute_clawback(
        env: Env,
        case_id: BytesN<32>,
        amount: i128,
    ) -> Result<Case, ClawCapError> {
        let config = load_config(&env)?;
        config.executor_a.require_auth();
        config.executor_b.require_auth();

        if amount <= 0 {
            return Err(ClawCapError::InvalidAmount);
        }
        let mut case = load_case(&env, &case_id)?;
        if env.ledger().sequence() > case.expiry_ledger {
            return Err(ClawCapError::CaseExpired);
        }
        case.used = match case.used.checked_add(amount) {
            Some(used) if used <= case.cap => used,
            _ => return Err(ClawCapError::ExceedsCaseCap),
        };

        // Effects before interaction.
        save_case(&env, &case);
        token::StellarAssetClient::new(&env, &config.sac).clawback(&case.target, &amount);

        ClawbackExecuted {
            case_id,
            target: case.target.clone(),
            amount,
            used: case.used,
            cap: case.cap,
        }
        .publish(&env);
        Ok(case)
    }

    pub fn get_config(env: Env) -> Result<Config, ClawCapError> {
        load_config(&env)
    }

    pub fn get_case(env: Env, case_id: BytesN<32>) -> Result<Case, ClawCapError> {
        load_config(&env)?;
        load_case(&env, &case_id)
    }
}

mod test;
