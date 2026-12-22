#![cfg(test)]
extern crate std;

use super::{Case, ClawCap, ClawCapClient, ClawCapError, Config, DataKey, TTL_EXTEND_TO};
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, AuthorizedFunction, AuthorizedInvocation, Events as _, IssuerFlags,
        Ledger as _, MockAuth, MockAuthInvoke,
    },
    token::{StellarAssetClient, TokenClient},
    vec, Address, BytesN, Env, IntoVal, Symbol,
};

const MAX_CASE_CAP: i128 = 100;
const MAX_WINDOW_CAP: i128 = 150;
const WINDOW_LEDGERS: u32 = 100;
const START_LEDGER: u32 = 1_000;

struct Setup<'a> {
    env: Env,
    clawcap: ClawCapClient<'a>,
    clawcap_id: Address,
    sac: Address,
    token: TokenClient<'a>,
    opener: Address,
    executor_a: Address,
    executor_b: Address,
    holder: Address,
}

/// Real SAC with clawback enabled, admin handed over to `clawcap`,
/// holder funded with 500 units. Not yet initialized.
fn setup_uninit<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_sequence_number(START_LEDGER);

    let issuer_admin = Address::generate(&env);
    let asset = env.register_stellar_asset_contract_v2(issuer_admin.clone());
    asset.issuer().set_flag(IssuerFlags::RevocableFlag);
    asset.issuer().set_flag(IssuerFlags::ClawbackEnabledFlag);
    let sac = asset.address();

    let holder = Address::generate(&env);
    StellarAssetClient::new(&env, &sac).mint(&holder, &500);

    let clawcap_id = env.register(ClawCap, ());
    StellarAssetClient::new(&env, &sac).set_admin(&clawcap_id);

    Setup {
        clawcap: ClawCapClient::new(&env, &clawcap_id),
        token: TokenClient::new(&env, &sac),
        opener: Address::generate(&env),
        executor_a: Address::generate(&env),
        executor_b: Address::generate(&env),
        env,
        clawcap_id,
        sac,
        holder,
    }
}

fn setup<'a>() -> Setup<'a> {
    let s = setup_uninit();
    s.clawcap.init(
        &s.sac,
        &s.opener,
        &s.executor_a,
        &s.executor_b,
        &MAX_CASE_CAP,
        &MAX_WINDOW_CAP,
        &WINDOW_LEDGERS,
    );
    s
}

fn case_id(env: &Env, n: u8) -> BytesN<32> {
    BytesN::from_array(env, &[n; 32])
}

fn expiry() -> u32 {
    START_LEDGER + 50
}

// ---------------------------------------------------------------- demo scenario

#[test]
fn demo_101_refused_100_accepted_plus_1_refused() {
    let s = setup();
    let id = case_id(&s.env, 1);
    assert_eq!(s.token.balance(&s.holder), 500);

    let case = s.clawcap.open_case(&id, &s.holder, &100, &expiry());
    assert_eq!(
        case,
        Case {
            case_id: id.clone(),
            target: s.holder.clone(),
            cap: 100,
            used: 0,
            opened_ledger: START_LEDGER,
            expiry_ledger: expiry(),
        }
    );
    assert_eq!(
        s.env.events().all().filter_by_contract(&s.clawcap_id),
        vec![
            &s.env,
            (
                s.clawcap_id.clone(),
                (
                    Symbol::new(&s.env, "case_opened"),
                    id.clone(),
                    s.holder.clone()
                )
                    .into_val(&s.env),
                (100_i128, expiry()).into_val(&s.env),
            ),
        ]
    );

    // 101 > 100: refused, balance untouched
    assert_eq!(
        s.clawcap.try_execute_clawback(&id, &101),
        Err(Ok(ClawCapError::ExceedsCaseCap))
    );
    assert_eq!(s.token.balance(&s.holder), 500);

    // 100: accepted, signed by both executors
    let case = s.clawcap.execute_clawback(&id, &100);
    assert_eq!(case.used, 100);
    // env.auths()/events() only reflect the last invocation: inspect before any other call.
    let auths = s.env.auths();
    let events = s.env.events().all().filter_by_contract(&s.clawcap_id);
    let signers: std::vec::Vec<Address> = auths.iter().map(|(a, _)| a.clone()).collect();
    assert!(signers.contains(&s.executor_a));
    assert!(signers.contains(&s.executor_b));
    assert_eq!(signers.len(), 2);
    assert_eq!(
        auths[0].1,
        AuthorizedInvocation {
            function: AuthorizedFunction::Contract((
                s.clawcap_id.clone(),
                Symbol::new(&s.env, "execute_clawback"),
                (id.clone(), 100_i128).into_val(&s.env),
            )),
            sub_invocations: std::vec![],
        }
    );
    assert_eq!(
        events,
        vec![
            &s.env,
            (
                s.clawcap_id.clone(),
                (
                    Symbol::new(&s.env, "clawback_executed"),
                    id.clone(),
                    s.holder.clone()
                )
                    .into_val(&s.env),
                (100_i128, 100_i128, 100_i128).into_val(&s.env),
            ),
        ]
    );
    assert_eq!(s.token.balance(&s.holder), 400);
    assert_eq!(s.clawcap.get_case(&id).used, 100);

    // +1 replay: refused, balance untouched
    assert_eq!(
        s.clawcap.try_execute_clawback(&id, &1),
        Err(Ok(ClawCapError::ExceedsCaseCap))
    );
    assert_eq!(s.token.balance(&s.holder), 400);
}

#[test]
fn partial_clawbacks_accumulate_up_to_cap() {
    let s = setup();
    let id = case_id(&s.env, 1);
    s.clawcap.open_case(&id, &s.holder, &100, &expiry());
    s.clawcap.execute_clawback(&id, &60);
    s.clawcap.execute_clawback(&id, &40);
    assert_eq!(s.token.balance(&s.holder), 400);
    assert_eq!(
        s.clawcap.try_execute_clawback(&id, &1),
        Err(Ok(ClawCapError::ExceedsCaseCap))
    );
}

#[test]
fn cumulative_cap_allows_60_and_rejects_second_60_without_moving_balance() {
    let s = setup();
    let id = case_id(&s.env, 1);
    s.clawcap.open_case(&id, &s.holder, &100, &expiry());

    let after_first = s.clawcap.execute_clawback(&id, &60);
    assert_eq!(after_first.used, 60);
    assert_eq!(s.token.balance(&s.holder), 440);

    // 60 + 60 = 120 > 100: refused, balance and cumulative usage stay untouched.
    assert_eq!(
        s.clawcap.try_execute_clawback(&id, &60),
        Err(Ok(ClawCapError::ExceedsCaseCap))
    );
    assert_eq!(s.token.balance(&s.holder), 440);
    assert_eq!(s.clawcap.get_case(&id).used, 60);
}

#[test]
fn failed_sac_clawback_leaves_case_usage_unchanged() {
    let s = setup();
    let id = case_id(&s.env, 1);
    s.clawcap.open_case(&id, &s.holder, &100, &expiry());

    // The holder already spent most of the balance: the SAC cannot take 60.
    let elsewhere = Address::generate(&s.env);
    s.token.transfer(&s.holder, &elsewhere, &450);
    assert!(s.clawcap.try_execute_clawback(&id, &60).is_err());
    assert_eq!(s.token.balance(&s.holder), 50);
    assert_eq!(s.clawcap.get_case(&id).used, 0);

    // Nothing was consumed by the failed call, so the full cap is still available.
    s.token.transfer(&elsewhere, &s.holder, &450);
    assert_eq!(s.clawcap.execute_clawback(&id, &100).used, 100);
    assert_eq!(s.token.balance(&s.holder), 400);
}

#[test]
fn amount_overflow_is_exceeds_case_cap() {
    let s = setup();
    let id = case_id(&s.env, 1);
    s.clawcap.open_case(&id, &s.holder, &100, &expiry());
    s.clawcap.execute_clawback(&id, &1);
    assert_eq!(
        s.clawcap.try_execute_clawback(&id, &i128::MAX),
        Err(Ok(ClawCapError::ExceedsCaseCap))
    );
    assert_eq!(s.token.balance(&s.holder), 499);
}

// ---------------------------------------------------------------- role separation

#[test]
fn init_rejects_duplicate_roles() {
    let s = setup_uninit();
    let (o, a, b) = (&s.opener, &s.executor_a, &s.executor_b);
    for (opener, ea, eb) in [(o, o, b), (o, a, o), (o, a, a)] {
        assert_eq!(
            s.clawcap.try_init(
                &s.sac,
                opener,
                ea,
                eb,
                &MAX_CASE_CAP,
                &MAX_WINDOW_CAP,
                &WINDOW_LEDGERS
            ),
            Err(Ok(ClawCapError::InvalidConfig))
        );
    }
}

#[test]
fn init_rejects_invalid_bounds() {
    let s = setup_uninit();
    for (case_cap, window_cap, window) in
        [(0, 150, 100), (-1, 150, 100), (100, 99, 100), (100, 150, 0)]
    {
        assert_eq!(
            s.clawcap.try_init(
                &s.sac,
                &s.opener,
                &s.executor_a,
                &s.executor_b,
                &case_cap,
                &window_cap,
                &window
            ),
            Err(Ok(ClawCapError::InvalidConfig))
        );
    }
}

#[test]
fn executor_cannot_open_case() {
    let s = setup();
    let id = case_id(&s.env, 1);
    let res = s
        .clawcap
        .mock_auths(&[MockAuth {
            address: &s.executor_a,
            invoke: &MockAuthInvoke {
                contract: &s.clawcap_id,
                fn_name: "open_case",
                args: (id.clone(), s.holder.clone(), 100_i128, expiry()).into_val(&s.env),
                sub_invokes: &[],
            },
        }])
        .try_open_case(&id, &s.holder, &100, &expiry());
    assert!(matches!(res, Err(Err(_))));
    s.env.mock_all_auths();
    assert_eq!(
        s.clawcap.try_get_case(&id),
        Err(Ok(ClawCapError::CaseNotFound))
    );
}

#[test]
fn opener_cannot_execute_clawback() {
    let s = setup();
    let id = case_id(&s.env, 1);
    s.clawcap.open_case(&id, &s.holder, &100, &expiry());
    let res = s
        .clawcap
        .mock_auths(&[MockAuth {
            address: &s.opener,
            invoke: &MockAuthInvoke {
                contract: &s.clawcap_id,
                fn_name: "execute_clawback",
                args: (id.clone(), 100_i128).into_val(&s.env),
                sub_invokes: &[],
            },
        }])
        .try_execute_clawback(&id, &100);
    assert!(matches!(res, Err(Err(_))));
    assert_eq!(s.token.balance(&s.holder), 500);
}

#[test]
fn open_case_requires_opener_auth() {
    let s = setup();
    let id = case_id(&s.env, 1);
    s.clawcap.open_case(&id, &s.holder, &100, &expiry());
    assert_eq!(
        s.env.auths(),
        std::vec![(
            s.opener.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    s.clawcap_id.clone(),
                    Symbol::new(&s.env, "open_case"),
                    (id.clone(), s.holder.clone(), 100_i128, expiry()).into_val(&s.env),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );
}

// ---------------------------------------------------------------- quorum 2/2

fn execute_with_single_executor(s: &Setup, executor: &Address) {
    let id = case_id(&s.env, 1);
    s.clawcap.open_case(&id, &s.holder, &100, &expiry());
    let res = s
        .clawcap
        .mock_auths(&[MockAuth {
            address: executor,
            invoke: &MockAuthInvoke {
                contract: &s.clawcap_id,
                fn_name: "execute_clawback",
                args: (id.clone(), 100_i128).into_val(&s.env),
                sub_invokes: &[],
            },
        }])
        .try_execute_clawback(&id, &100);
    assert!(matches!(res, Err(Err(_))));
    assert_eq!(s.token.balance(&s.holder), 500);
    s.env.mock_all_auths();
    assert_eq!(s.clawcap.get_case(&id).used, 0);
}

#[test]
fn quorum_executor_a_alone_fails() {
    let s = setup();
    let a = s.executor_a.clone();
    execute_with_single_executor(&s, &a);
}

#[test]
fn quorum_executor_b_alone_fails() {
    let s = setup();
    let b = s.executor_b.clone();
    execute_with_single_executor(&s, &b);
}

#[test]
fn quorum_both_executors_succeeds_with_explicit_auths() {
    let s = setup();
    let id = case_id(&s.env, 1);
    s.clawcap.open_case(&id, &s.holder, &100, &expiry());
    let args = (id.clone(), 100_i128).into_val(&s.env);
    let invoke = MockAuthInvoke {
        contract: &s.clawcap_id,
        fn_name: "execute_clawback",
        args,
        sub_invokes: &[],
    };
    s.clawcap
        .mock_auths(&[
            MockAuth {
                address: &s.executor_a,
                invoke: &invoke,
            },
            MockAuth {
                address: &s.executor_b,
                invoke: &invoke,
            },
        ])
        .execute_clawback(&id, &100);
    assert_eq!(s.token.balance(&s.holder), 400);
}

// ---------------------------------------------------------------- bounds & expiry

#[test]
fn open_case_rejects_cap_above_max_case_cap() {
    let s = setup();
    assert_eq!(
        s.clawcap.try_open_case(
            &case_id(&s.env, 1),
            &s.holder,
            &(MAX_CASE_CAP + 1),
            &expiry()
        ),
        Err(Ok(ClawCapError::ExceedsMaxCaseCap))
    );
}

#[test]
fn open_case_rejects_non_positive_cap() {
    let s = setup();
    for cap in [0_i128, -5] {
        assert_eq!(
            s.clawcap
                .try_open_case(&case_id(&s.env, 1), &s.holder, &cap, &expiry()),
            Err(Ok(ClawCapError::InvalidAmount))
        );
    }
}

#[test]
fn execute_rejects_non_positive_amount() {
    let s = setup();
    let id = case_id(&s.env, 1);
    s.clawcap.open_case(&id, &s.holder, &100, &expiry());
    for amount in [0_i128, -1] {
        assert_eq!(
            s.clawcap.try_execute_clawback(&id, &amount),
            Err(Ok(ClawCapError::InvalidAmount))
        );
    }
    assert_eq!(s.token.balance(&s.holder), 500);
}

#[test]
fn open_case_rejects_expiry_not_in_future() {
    let s = setup();
    for exp in [START_LEDGER, START_LEDGER - 1] {
        assert_eq!(
            s.clawcap
                .try_open_case(&case_id(&s.env, 1), &s.holder, &10, &exp),
            Err(Ok(ClawCapError::InvalidExpiry))
        );
    }
}

#[test]
fn open_case_rejects_duplicate_case_id() {
    let s = setup();
    let id = case_id(&s.env, 1);
    s.clawcap.open_case(&id, &s.holder, &10, &expiry());
    let other = Address::generate(&s.env);
    assert_eq!(
        s.clawcap.try_open_case(&id, &other, &10, &expiry()),
        Err(Ok(ClawCapError::CaseAlreadyExists))
    );
}

#[test]
fn duplicate_case_id_rejected_even_after_window_and_expiry() {
    let s = setup();
    let id = case_id(&s.env, 1);
    s.clawcap.open_case(&id, &s.holder, &10, &expiry());
    s.env
        .ledger()
        .set_sequence_number(START_LEDGER + WINDOW_LEDGERS + 100);
    assert_eq!(
        s.clawcap
            .try_open_case(&id, &s.holder, &10, &(START_LEDGER + WINDOW_LEDGERS + 200)),
        Err(Ok(ClawCapError::CaseAlreadyExists))
    );
}

#[test]
fn rolling_window_cap_per_target() {
    let s = setup();
    s.clawcap
        .open_case(&case_id(&s.env, 1), &s.holder, &100, &expiry());
    // 100 + 60 > 150
    assert_eq!(
        s.clawcap
            .try_open_case(&case_id(&s.env, 2), &s.holder, &60, &expiry()),
        Err(Ok(ClawCapError::ExceedsWindowCap))
    );
    // 100 + 50 == 150 is allowed
    s.clawcap
        .open_case(&case_id(&s.env, 3), &s.holder, &50, &expiry());
    assert_eq!(
        s.clawcap
            .try_open_case(&case_id(&s.env, 4), &s.holder, &1, &expiry()),
        Err(Ok(ClawCapError::ExceedsWindowCap))
    );
    // other target has its own window
    let other = Address::generate(&s.env);
    s.clawcap
        .open_case(&case_id(&s.env, 5), &other, &100, &expiry());
}

#[test]
fn rolling_window_frees_up_after_window_ledgers() {
    let s = setup();
    s.clawcap
        .open_case(&case_id(&s.env, 1), &s.holder, &100, &expiry());
    s.clawcap
        .open_case(&case_id(&s.env, 2), &s.holder, &50, &expiry());

    // last ledger still inside the window
    s.env
        .ledger()
        .set_sequence_number(START_LEDGER + WINDOW_LEDGERS - 1);
    let exp = START_LEDGER + WINDOW_LEDGERS + 50;
    assert_eq!(
        s.clawcap
            .try_open_case(&case_id(&s.env, 3), &s.holder, &100, &exp),
        Err(Ok(ClawCapError::ExceedsWindowCap))
    );

    // first ledger outside the window: earlier cases no longer count
    s.env
        .ledger()
        .set_sequence_number(START_LEDGER + WINDOW_LEDGERS);
    let case = s
        .clawcap
        .open_case(&case_id(&s.env, 3), &s.holder, &100, &exp);
    assert_eq!(case.opened_ledger, START_LEDGER + WINDOW_LEDGERS);
    assert_eq!(
        s.clawcap
            .try_open_case(&case_id(&s.env, 4), &s.holder, &51, &exp),
        Err(Ok(ClawCapError::ExceedsWindowCap))
    );
}

#[test]
fn execute_allowed_on_expiry_ledger_rejected_after() {
    let s = setup();
    let id = case_id(&s.env, 1);
    s.clawcap.open_case(&id, &s.holder, &100, &expiry());

    s.env.ledger().set_sequence_number(expiry());
    s.clawcap.execute_clawback(&id, &10);
    assert_eq!(s.token.balance(&s.holder), 490);

    s.env.ledger().set_sequence_number(expiry() + 1);
    assert_eq!(
        s.clawcap.try_execute_clawback(&id, &10),
        Err(Ok(ClawCapError::CaseExpired))
    );
    assert_eq!(s.token.balance(&s.holder), 490);
}

#[test]
fn execute_unknown_case_fails() {
    let s = setup();
    assert_eq!(
        s.clawcap.try_execute_clawback(&case_id(&s.env, 9), &1),
        Err(Ok(ClawCapError::CaseNotFound))
    );
    assert_eq!(
        s.clawcap.try_get_case(&case_id(&s.env, 9)),
        Err(Ok(ClawCapError::CaseNotFound))
    );
}

// ---------------------------------------------------------------- no backdoor

#[test]
fn init_stores_config_and_cannot_be_called_twice() {
    let s = setup();
    assert_eq!(
        s.clawcap.get_config(),
        Config {
            sac: s.sac.clone(),
            opener: s.opener.clone(),
            executor_a: s.executor_a.clone(),
            executor_b: s.executor_b.clone(),
            max_case_cap: MAX_CASE_CAP,
            max_window_cap: MAX_WINDOW_CAP,
            window_ledgers: WINDOW_LEDGERS,
        }
    );
    let attacker = Address::generate(&s.env);
    let b = Address::generate(&s.env);
    assert_eq!(
        s.clawcap.try_init(
            &s.sac,
            &attacker,
            &s.executor_a,
            &b,
            &1_000_000,
            &1_000_000,
            &1
        ),
        Err(Ok(ClawCapError::AlreadyInitialized))
    );
    assert_eq!(s.clawcap.get_config().opener, s.opener);
}

#[test]
fn calls_before_init_fail_not_initialized() {
    let s = setup_uninit();
    let id = case_id(&s.env, 1);
    assert_eq!(
        s.clawcap.try_get_config(),
        Err(Ok(ClawCapError::NotInitialized))
    );
    assert_eq!(
        s.clawcap.try_open_case(&id, &s.holder, &10, &expiry()),
        Err(Ok(ClawCapError::NotInitialized))
    );
    assert_eq!(
        s.clawcap.try_execute_clawback(&id, &10),
        Err(Ok(ClawCapError::NotInitialized))
    );
    assert_eq!(
        s.clawcap.try_get_case(&id),
        Err(Ok(ClawCapError::NotInitialized))
    );
}

// ---------------------------------------------------------------- storage lifetime and scope

/// Archived entries would make a case unreadable until someone restores it.
#[test]
fn opening_and_recovering_keep_the_case_and_config_alive() {
    let s = setup();
    let id = case_id(&s.env, 1);
    let ttls = || {
        s.env.as_contract(&s.clawcap_id, || {
            let persistent = s.env.storage().persistent();
            (
                s.env.storage().instance().get_ttl(),
                persistent.get_ttl(&DataKey::Case(id.clone())),
                persistent.get_ttl(&DataKey::Window(s.holder.clone())),
            )
        })
    };

    s.clawcap
        .open_case(&id, &s.holder, &100, &(START_LEDGER + TTL_EXTEND_TO));
    assert_eq!(ttls(), (TTL_EXTEND_TO, TTL_EXTEND_TO, TTL_EXTEND_TO));

    let elapsed = TTL_EXTEND_TO - 100;
    s.env.ledger().set_sequence_number(START_LEDGER + elapsed);
    s.clawcap.execute_clawback(&id, &60);
    assert_eq!(ttls(), (TTL_EXTEND_TO, TTL_EXTEND_TO, 100));
}

/// The documented limit of the design: caps are per case, and nothing on-chain links two cases.
#[test]
fn a_second_case_for_the_same_holder_can_take_more() {
    let s = setup();
    let (first, second) = (case_id(&s.env, 1), case_id(&s.env, 2));
    s.clawcap.open_case(&first, &s.holder, &100, &expiry());
    s.clawcap.execute_clawback(&first, &100);
    s.clawcap.open_case(&second, &s.holder, &50, &expiry());
    s.clawcap.execute_clawback(&second, &50);
    assert_eq!(s.token.balance(&s.holder), 350);
}

/// Handing the asset to ClawCap ends minting, freezing and any later change of administrator.
#[test]
fn exports_only_the_five_documented_functions() {
    let source = include_str!("lib.rs");
    let exported: std::vec::Vec<&str> = source
        .lines()
        .filter_map(|line| line.trim().strip_prefix("pub fn "))
        .map(|line| line.split('(').next().unwrap())
        .collect();
    assert_eq!(
        exported,
        [
            "init",
            "open_case",
            "execute_clawback",
            "get_config",
            "get_case"
        ]
    );
}
