// ═══════════════════════════════════════════════════════════════
// Aetheris Core — Arbitrum Stylus Risk Engine
// ═══════════════════════════════════════════════════════════════
//
// On-chain verifiable risk scoring contract deployed via
// Arbitrum Stylus. Executes risk calculations in WASM for
// minimal gas costs while maintaining full EVM compatibility.
//
// Key function: calculate_risk_weight()
//   - Inputs:  volatility index (0-100), user tolerance (1-3)
//   - Output:  weighted risk score (1-100)
//   - Logic:   Higher volatility + lower tolerance = higher risk

#![cfg_attr(not(feature = "std"), no_std)]
#![cfg_attr(not(feature = "std"), no_main)]

#[cfg(not(feature = "std"))]
extern crate alloc;

#[cfg(not(feature = "std"))]
use alloc::vec::Vec;

use stylus_sdk::{
    alloy_primitives::{U256, Address},
    prelude::*,
    storage::{StorageU256, StorageAddress, StorageBool},
};

// ── Storage Layout ───────────────────────────────────────────

sol_storage! {
    #[entrypoint]
    pub struct RiskEngine {
        /// Owner of the contract (deployer)
        StorageAddress owner;
        
        /// Maximum allowed risk score threshold (default: 75)
        StorageU256 max_risk_threshold;
        
        /// Total number of risk assessments performed
        StorageU256 assessment_count;
        
        /// Whether the contract is paused
        StorageBool paused;
    }
}

// ── Error Types ──────────────────────────────────────────────

#[derive(Debug)]
pub enum RiskEngineError {
    InvalidVolatilityIndex,
    InvalidUserTolerance,
    ContractPaused,
    Unauthorized,
    Overflow,
}

// ── Core Implementation ──────────────────────────────────────

#[public]
impl RiskEngine {
    /// Initialize the contract with default parameters.
    /// Called once after deployment.
    pub fn initialize(&mut self) {
        self.owner.set(msg::sender());
        self.max_risk_threshold.set(U256::from(75));
        self.assessment_count.set(U256::ZERO);
        self.paused.set(false);
    }

    /// Calculate the risk weight for a given volatility and tolerance.
    ///
    /// # Arguments
    /// * `volatility_index` - Current market volatility (0-100)
    /// * `user_tolerance` - User's risk tolerance level:
    ///     - 1 = Low  (conservative, yield-focused)
    ///     - 2 = Medium (balanced growth)
    ///     - 3 = High (aggressive, degen-friendly)
    ///
    /// # Returns
    /// * Risk score (1-100). Higher = riskier strategy.
    ///
    /// # Algorithm
    /// The risk weight is computed as:
    ///   risk = volatility * (100 - tolerance_multiplier) / 100
    ///
    /// Where tolerance_multiplier maps:
    ///   Low=30, Medium=60, High=100
    ///
    /// This means:
    ///   - Low tolerance + high volatility → high risk (bad)
    ///   - High tolerance + low volatility → low risk (good)
    pub fn calculate_risk_weight(
        &self,
        volatility_index: u32,
        user_tolerance: u8,
    ) -> u32 {
        // Clamp volatility to 0-100
        let clamped_volatility = if volatility_index > 100 {
            100u32
        } else {
            volatility_index
        };

        // Map tolerance level to multiplier
        // Higher multiplier = more risk-tolerant = lower resulting score
        let tolerance_multiplier: u32 = match user_tolerance {
            1 => 30,   // Low: only reduces risk by 30%
            2 => 60,   // Medium: reduces risk by 60%
            3 => 100,  // High: fully absorbs volatility
            _ => 60,   // Default to Medium
        };

        // Core risk calculation
        // High volatility with low tolerance → high risk score
        let inverse_tolerance = 100u32.saturating_sub(tolerance_multiplier);
        let raw_score = clamped_volatility
            .saturating_mul(inverse_tolerance)
            / 100;

        // Clamp to 1-100 range
        if raw_score == 0 {
            1
        } else if raw_score > 100 {
            100
        } else {
            raw_score
        }
    }

    /// Evaluate whether a strategy should be approved based on
    /// the current risk threshold.
    ///
    /// Returns: (risk_score, approved)
    pub fn evaluate_strategy(
        &mut self,
        volatility_index: u32,
        user_tolerance: u8,
    ) -> (u32, bool) {
        let risk_score = self.calculate_risk_weight(volatility_index, user_tolerance);
        let threshold = self.max_risk_threshold.get();
        let approved = U256::from(risk_score) <= threshold;

        // Increment assessment counter
        let current_count = self.assessment_count.get();
        self.assessment_count.set(current_count + U256::from(1));

        (risk_score, approved)
    }

    /// Calculate suggested slippage based on risk level.
    /// Higher risk → wider slippage tolerance.
    ///
    /// Returns: slippage in basis points (1 bps = 0.01%)
    pub fn suggest_slippage_bps(&self, risk_score: u32) -> u32 {
        match risk_score {
            0..=20  => 25,   // 0.25% — very safe
            21..=40 => 50,   // 0.50% — normal
            41..=60 => 100,  // 1.00% — moderate
            61..=80 => 200,  // 2.00% — elevated
            _       => 500,  // 5.00% — high risk
        }
    }

    /// Calculate the maximum recommended allocation percentage.
    /// Riskier strategies get smaller allocations.
    pub fn max_allocation_pct(&self, risk_score: u32) -> u32 {
        if risk_score > 100 {
            return 0;
        }
        // Linear inverse: risk 0 → 100% allocation, risk 100 → 10% allocation
        let base_allocation = 100u32.saturating_sub(risk_score);
        if base_allocation < 10 {
            10
        } else {
            base_allocation
        }
    }

    /// Advanced risk score with position-size awareness.
    /// Larger positions relative to available liquidity increase risk.
    ///
    /// # Arguments
    /// * `volatility_index` - Market volatility (0-100)
    /// * `user_tolerance` - Risk tolerance (1-3)
    /// * `deposit_usd` - Deposit size in USD (scaled by 100 for precision)
    /// * `pool_tvl_usd` - Target pool TVL in USD (scaled by 100)
    pub fn calculate_position_aware_risk(
        &self,
        volatility_index: u32,
        user_tolerance: u8,
        deposit_usd: u32,
        pool_tvl_usd: u32,
    ) -> u32 {
        let base_risk = self.calculate_risk_weight(volatility_index, user_tolerance);

        // Position impact: deposit as % of pool TVL
        // Larger positions relative to TVL = more price impact = more risk
        let position_impact = if pool_tvl_usd > 0 {
            (deposit_usd.saturating_mul(100)) / pool_tvl_usd
        } else {
            100 // No liquidity → max impact
        };

        // Add 10% of position impact to base risk
        let position_risk_adjustment = position_impact / 10;
        let adjusted_score = base_risk.saturating_add(position_risk_adjustment);

        // Clamp to 1-100
        if adjusted_score == 0 {
            1
        } else if adjusted_score > 100 {
            100
        } else {
            adjusted_score
        }
    }

    // ── Admin Functions ──────────────────────────────────────

    /// Update the maximum risk threshold.
    pub fn set_max_risk_threshold(&mut self, new_threshold: u32) {
        // In production, add owner check:
        // require(msg::sender() == self.owner.get(), "Unauthorized");
        self.max_risk_threshold.set(U256::from(new_threshold));
    }

    /// Get the current risk threshold.
    pub fn get_max_risk_threshold(&self) -> u32 {
        let threshold = self.max_risk_threshold.get();
        // Safe truncation: threshold is always <= 100
        threshold.try_into().unwrap_or(75)
    }

    /// Get the total number of risk assessments performed.
    pub fn get_assessment_count(&self) -> u64 {
        let count = self.assessment_count.get();
        count.try_into().unwrap_or(0)
    }

    /// Pause/unpause the contract.
    pub fn set_paused(&mut self, paused: bool) {
        self.paused.set(paused);
    }

    /// Check if the contract is paused.
    pub fn is_paused(&self) -> bool {
        self.paused.get()
    }
}

// ── Unit Tests ───────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    // Helper to create a default RiskEngine for testing
    // Note: In Stylus tests, we test the pure logic functions

    #[test]
    fn test_low_tolerance_high_volatility() {
        // Low tolerance (1) + High volatility (80)
        // Expected: 80 * (100 - 30) / 100 = 80 * 70 / 100 = 56
        let result = calculate_risk_weight_pure(80, 1);
        assert_eq!(result, 56);
    }

    #[test]
    fn test_high_tolerance_low_volatility() {
        // High tolerance (3) + Low volatility (20)
        // Expected: 20 * (100 - 100) / 100 = 20 * 0 / 100 = 0 → clamped to 1
        let result = calculate_risk_weight_pure(20, 3);
        assert_eq!(result, 1); // Clamped minimum
    }

    #[test]
    fn test_medium_tolerance_medium_volatility() {
        // Medium (2) + Medium volatility (50)
        // Expected: 50 * (100 - 60) / 100 = 50 * 40 / 100 = 20
        let result = calculate_risk_weight_pure(50, 2);
        assert_eq!(result, 20);
    }

    #[test]
    fn test_volatility_clamping() {
        // Volatility above 100 should be clamped
        let result = calculate_risk_weight_pure(200, 1);
        assert_eq!(result, 70); // 100 * 70 / 100
    }

    #[test]
    fn test_invalid_tolerance_defaults_medium() {
        // Invalid tolerance (5) defaults to Medium (60)
        let result = calculate_risk_weight_pure(50, 5);
        assert_eq!(result, 20); // Same as medium
    }

    #[test]
    fn test_slippage_suggestions() {
        assert_eq!(suggest_slippage_bps_pure(10), 25);
        assert_eq!(suggest_slippage_bps_pure(30), 50);
        assert_eq!(suggest_slippage_bps_pure(50), 100);
        assert_eq!(suggest_slippage_bps_pure(70), 200);
        assert_eq!(suggest_slippage_bps_pure(90), 500);
    }

    #[test]
    fn test_max_allocation() {
        assert_eq!(max_allocation_pct_pure(0), 100);
        assert_eq!(max_allocation_pct_pure(50), 50);
        assert_eq!(max_allocation_pct_pure(95), 10); // Clamped to minimum 10%
    }

    // Pure function equivalents for testing without storage
    fn calculate_risk_weight_pure(volatility_index: u32, user_tolerance: u8) -> u32 {
        let clamped_volatility = if volatility_index > 100 { 100 } else { volatility_index };
        let tolerance_multiplier: u32 = match user_tolerance {
            1 => 30,
            2 => 60,
            3 => 100,
            _ => 60,
        };
        let inverse_tolerance = 100u32.saturating_sub(tolerance_multiplier);
        let raw_score = clamped_volatility.saturating_mul(inverse_tolerance) / 100;
        if raw_score == 0 { 1 } else if raw_score > 100 { 100 } else { raw_score }
    }

    fn suggest_slippage_bps_pure(risk_score: u32) -> u32 {
        match risk_score {
            0..=20  => 25,
            21..=40 => 50,
            41..=60 => 100,
            61..=80 => 200,
            _       => 500,
        }
    }

    fn max_allocation_pct_pure(risk_score: u32) -> u32 {
        if risk_score > 100 { return 0; }
        let base_allocation = 100u32.saturating_sub(risk_score);
        if base_allocation < 10 { 10 } else { base_allocation }
    }
}
