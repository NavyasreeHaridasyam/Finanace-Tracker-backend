const express = require('express');
const router = express.Router();
const Budget = require('../models/Budget');
const Transaction = require('../models/Transaction');
const { protect } = require('../middleware/auth');

// All routes are protected
router.use(protect);

// Helper function to calculate spent amount
const calculateSpent = async (userId, category, startDate, endDate) => {
  const query = {
    user: userId,
    type: 'expense',
    date: { $gte: startDate, $lte: endDate }
  };

  if (category !== 'total') {
    query.category = category;
  }

  const result = await Transaction.aggregate([
    { $match: query },
    { $group: { _id: null, total: { $sum: '$amount' } } }
  ]);

  return result.length > 0 ? result[0].total : 0;
};

// @route   GET /api/budgets
// @desc    Get all budgets for logged-in user
// @access  Private
router.get('/', async (req, res) => {
  try {
    const budgets = await Budget.find({ user: req.user._id, isActive: true })
      .sort({ createdAt: -1 });

    // Update spent amounts
    const updatedBudgets = await Promise.all(
      budgets.map(async (budget) => {
        const spent = await calculateSpent(
          req.user._id,
          budget.category,
          budget.startDate,
          budget.endDate
        );
        budget.spent = spent;
        await budget.save();
        return budget;
      })
    );

    res.json({
      success: true,
      data: updatedBudgets
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// @route   GET /api/budgets/:id
// @desc    Get single budget
// @access  Private
router.get('/:id', async (req, res) => {
  try {
    const budget = await Budget.findOne({
      _id: req.params.id,
      user: req.user._id
    });

    if (!budget) {
      return res.status(404).json({
        success: false,
        message: 'Budget not found'
      });
    }

    // Update spent amount
    const spent = await calculateSpent(
      req.user._id,
      budget.category,
      budget.startDate,
      budget.endDate
    );
    budget.spent = spent;
    await budget.save();

    res.json({
      success: true,
      data: budget
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// @route   POST /api/budgets
// @desc    Create new budget
// @access  Private
router.post('/', async (req, res) => {
  try {
    const { category, amount, period, alertThreshold } = req.body;

    // Calculate start and end dates based on period
    const startDate = new Date();
    let endDate = new Date();

    if (period === 'monthly') {
      endDate.setMonth(endDate.getMonth() + 1);
    } else if (period === 'yearly') {
      endDate.setFullYear(endDate.getFullYear() + 1);
    }

    // Check if budget already exists for this category and period
    const existingBudget = await Budget.findOne({
      user: req.user._id,
      category,
      period,
      isActive: true,
      endDate: { $gt: new Date() }
    });

    if (existingBudget) {
      return res.status(400).json({
        success: false,
        message: 'An active budget already exists for this category'
      });
    }

    const budget = await Budget.create({
      user: req.user._id,
      category,
      amount,
      period,
      alertThreshold: alertThreshold || 80,
      startDate,
      endDate
    });

    res.status(201).json({
      success: true,
      data: budget
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message
    });
  }
});

// @route   PUT /api/budgets/:id
// @desc    Update budget
// @access  Private
router.put('/:id', async (req, res) => {
  try {
    let budget = await Budget.findOne({
      _id: req.params.id,
      user: req.user._id
    });

    if (!budget) {
      return res.status(404).json({
        success: false,
        message: 'Budget not found'
      });
    }

    budget = await Budget.findByIdAndUpdate(
      req.params.id,
      req.body,
      { new: true, runValidators: true }
    );

    res.json({
      success: true,
      data: budget
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message
    });
  }
});

// @route   DELETE /api/budgets/:id
// @desc    Delete budget (soft delete - set isActive to false)
// @access  Private
router.delete('/:id', async (req, res) => {
  try {
    const budget = await Budget.findOne({
      _id: req.params.id,
      user: req.user._id
    });

    if (!budget) {
      return res.status(404).json({
        success: false,
        message: 'Budget not found'
      });
    }

    budget.isActive = false;
    await budget.save();

    res.json({
      success: true,
      message: 'Budget deleted successfully'
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// @route   GET /api/budgets/alerts/check
// @desc    Check for budget alerts
// @access  Private
router.get('/alerts/check', async (req, res) => {
  try {
    const budgets = await Budget.find({
      user: req.user._id,
      isActive: true,
      endDate: { $gt: new Date() }
    });

    const alerts = [];

    for (const budget of budgets) {
      const spent = await calculateSpent(
        req.user._id,
        budget.category,
        budget.startDate,
        budget.endDate
      );

      budget.spent = spent;
      await budget.save();

      const percentageUsed = (spent / budget.amount) * 100;

      if (percentageUsed >= budget.alertThreshold) {
        alerts.push({
          budgetId: budget._id,
          category: budget.category,
          amount: budget.amount,
          spent,
          percentageUsed: percentageUsed.toFixed(2),
          message: percentageUsed >= 100 
            ? `Budget exceeded for ${budget.category}!` 
            : `${budget.alertThreshold}% of budget used for ${budget.category}`
        });
      }
    }

    res.json({
      success: true,
      data: alerts
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

module.exports = router;