const express = require('express');
const router = express.Router();
const Transaction = require('../models/Transaction');
const Budget = require('../models/Budget');
const { protect } = require('../middleware/auth');

// All routes are protected
router.use(protect);

// Helper function to get date range
const getDateRange = (period) => {
  const endDate = new Date();
  const startDate = new Date();
  
  switch(period) {
    case 'week':
      startDate.setDate(startDate.getDate() - 7);
      break;
    case 'month':
      startDate.setMonth(startDate.getMonth() - 1);
      break;
    case 'quarter':
      startDate.setMonth(startDate.getMonth() - 3);
      break;
    case 'year':
      startDate.setFullYear(startDate.getFullYear() - 1);
      break;
    default:
      startDate.setMonth(startDate.getMonth() - 1);
  }
  
  return { startDate, endDate };
};

// @route   GET /api/ai-insights/spending-analysis
// @desc    Get AI-powered spending analysis
// @access  Private
router.get('/spending-analysis', async (req, res) => {
  try {
    const { period = 'month' } = req.query;
    const { startDate, endDate } = getDateRange(period);

    // Get all expenses in the period
    const expenses = await Transaction.find({
      user: req.user._id,
      type: 'expense',
      date: { $gte: startDate, $lte: endDate }
    });

    // Calculate category-wise spending
    const categorySpending = await Transaction.aggregate([
      {
        $match: {
          user: req.user._id,
          type: 'expense',
          date: { $gte: startDate, $lte: endDate }
        }
      },
      {
        $group: {
          _id: '$category',
          total: { $sum: '$amount' },
          count: { $sum: 1 },
          avg: { $avg: '$amount' }
        }
      },
      { $sort: { total: -1 } }
    ]);

    const totalExpense = categorySpending.reduce((sum, cat) => sum + cat.total, 0);

    // Generate insights
    const insights = [];

    // Insight 1: Top spending category
    if (categorySpending.length > 0) {
      const topCategory = categorySpending[0];
      const percentage = ((topCategory.total / totalExpense) * 100).toFixed(1);
      insights.push({
        type: 'top-category',
        title: 'Biggest Expense Category',
        message: `You spent ${percentage}% of your total expenses on ${topCategory._id}`,
        amount: topCategory.total,
        category: topCategory._id,
        severity: percentage > 50 ? 'high' : 'medium'
      });
    }

    // Insight 2: Unusual spending patterns
    const avgDailyExpense = totalExpense / ((endDate - startDate) / (1000 * 60 * 60 * 24));
    const dailyExpenses = await Transaction.aggregate([
      {
        $match: {
          user: req.user._id,
          type: 'expense',
          date: { $gte: startDate, $lte: endDate }
        }
      },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$date' } },
          total: { $sum: '$amount' }
        }
      }
    ]);

    const highSpendingDays = dailyExpenses.filter(day => day.total > avgDailyExpense * 2);
    if (highSpendingDays.length > 0) {
      insights.push({
        type: 'unusual-spending',
        title: 'High Spending Days Detected',
        message: `You had ${highSpendingDays.length} days with unusually high spending`,
        severity: 'medium',
        details: highSpendingDays
      });
    }

    // Insight 3: Comparison with previous period
    const prevStartDate = new Date(startDate);
    const prevEndDate = new Date(startDate);
    const periodDiff = endDate - startDate;
    prevStartDate.setTime(prevStartDate.getTime() - periodDiff);

    const prevExpenses = await Transaction.aggregate([
      {
        $match: {
          user: req.user._id,
          type: 'expense',
          date: { $gte: prevStartDate, $lt: startDate }
        }
      },
      {
        $group: {
          _id: null,
          total: { $sum: '$amount' }
        }
      }
    ]);

    const prevTotal = prevExpenses.length > 0 ? prevExpenses[0].total : 0;
    const changePercentage = prevTotal > 0 ? (((totalExpense - prevTotal) / prevTotal) * 100).toFixed(1) : 0;

    if (Math.abs(changePercentage) > 10) {
      insights.push({
        type: 'period-comparison',
        title: 'Spending Trend',
        message: changePercentage > 0 
          ? `Your spending increased by ${changePercentage}% compared to the previous period`
          : `Great! Your spending decreased by ${Math.abs(changePercentage)}% compared to the previous period`,
        severity: changePercentage > 20 ? 'high' : 'low',
        changePercentage: parseFloat(changePercentage)
      });
    }

    res.json({
      success: true,
      data: {
        period,
        totalExpense,
        categoryBreakdown: categorySpending,
        insights
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// @route   GET /api/ai-insights/budget-recommendations
// @desc    Get AI-powered budget recommendations
// @access  Private
router.get('/budget-recommendations', async (req, res) => {
  try {
    const { startDate, endDate } = getDateRange('quarter');

    // Get spending by category for the last 3 months
    const categorySpending = await Transaction.aggregate([
      {
        $match: {
          user: req.user._id,
          type: 'expense',
          date: { $gte: startDate, $lte: endDate }
        }
      },
      {
        $group: {
          _id: '$category',
          total: { $sum: '$amount' },
          count: { $sum: 1 },
          avg: { $avg: '$amount' }
        }
      }
    ]);

    // Calculate monthly average for each category
    const monthsInPeriod = 3;
    const recommendations = categorySpending.map(cat => {
      const monthlyAvg = cat.total / monthsInPeriod;
      // Add 10% buffer for budget recommendation
      const recommendedBudget = Math.ceil(monthlyAvg * 1.1);
      
      return {
        category: cat._id,
        currentMonthlyAvg: Math.round(monthlyAvg),
        recommendedBudget,
        reasoning: `Based on your average spending of ${Math.round(monthlyAvg)} per month, with a 10% buffer`
      };
    });

    // Calculate total recommended budget
    const totalRecommended = recommendations.reduce((sum, rec) => sum + rec.recommendedBudget, 0);

    // Get user's monthly income for comparison
    const user = req.user;
    let savingsRecommendation = null;
    
    if (user.monthlyIncome > 0) {
      const savingsRate = ((user.monthlyIncome - totalRecommended) / user.monthlyIncome) * 100;
      savingsRecommendation = {
        monthlyIncome: user.monthlyIncome,
        totalBudget: totalRecommended,
        potentialSavings: user.monthlyIncome - totalRecommended,
        savingsRate: savingsRate.toFixed(1),
        message: savingsRate >= 20 
          ? 'Excellent! You can save over 20% of your income'
          : savingsRate >= 10
          ? 'Good savings rate. Try to increase to 20% or more'
          : 'Consider reducing expenses to save at least 10-20% of your income'
      };
    }

    res.json({
      success: true,
      data: {
        recommendations,
        totalRecommended,
        savingsRecommendation
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// @route   GET /api/ai-insights/predictions
// @desc    Get spending predictions for next month
// @access  Private
router.get('/predictions', async (req, res) => {
  try {
    const { startDate, endDate } = getDateRange('quarter');

    // Get monthly spending for last 3 months
    const monthlyData = await Transaction.aggregate([
      {
        $match: {
          user: req.user._id,
          type: 'expense',
          date: { $gte: startDate, $lte: endDate }
        }
      },
      {
        $group: {
          _id: {
            year: { $year: '$date' },
            month: { $month: '$date' }
          },
          total: { $sum: '$amount' }
        }
      },
      { $sort: { '_id.year': 1, '_id.month': 1 } }
    ]);

    if (monthlyData.length < 2) {
      return res.json({
        success: true,
        data: {
          prediction: null,
          message: 'Not enough data for predictions. Add more transactions.'
        }
      });
    }

    // Simple linear regression for prediction
    const totals = monthlyData.map(m => m.total);
    const avg = totals.reduce((a, b) => a + b, 0) / totals.length;
    
    // Calculate trend
    let trend = 0;
    if (totals.length >= 2) {
      trend = (totals[totals.length - 1] - totals[0]) / totals.length;
    }

    const predictedSpending = Math.max(0, Math.round(avg + trend));

    // Category-wise predictions
    const categoryPredictions = await Transaction.aggregate([
      {
        $match: {
          user: req.user._id,
          type: 'expense',
          date: { $gte: startDate, $lte: endDate }
        }
      },
      {
        $group: {
          _id: '$category',
          avgMonthly: { $avg: '$amount' },
          count: { $sum: 1 }
        }
      }
    ]);

    res.json({
      success: true,
      data: {
        prediction: {
          nextMonthEstimate: predictedSpending,
          trend: trend > 0 ? 'increasing' : trend < 0 ? 'decreasing' : 'stable',
          confidence: monthlyData.length >= 3 ? 'medium' : 'low',
          historicalAverage: Math.round(avg)
        },
        categoryPredictions: categoryPredictions.map(cat => ({
          category: cat._id,
          estimatedSpending: Math.round(cat.avgMonthly)
        }))
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// @route   GET /api/ai-insights/financial-health
// @desc    Get overall financial health score
// @access  Private
router.get('/financial-health', async (req, res) => {
  try {
    const { startDate, endDate } = getDateRange('month');

    // Get income and expenses
    const summary = await Transaction.aggregate([
      {
        $match: {
          user: req.user._id,
          date: { $gte: startDate, $lte: endDate }
        }
      },
      {
        $group: {
          _id: '$type',
          total: { $sum: '$amount' }
        }
      }
    ]);

    const income = summary.find(s => s._id === 'income')?.total || 0;
    const expense = summary.find(s => s._id === 'expense')?.total || 0;

    // Calculate financial health metrics
    let score = 100;
    const factors = [];

    // Factor 1: Savings rate (40 points)
    const savingsRate = income > 0 ? ((income - expense) / income) * 100 : 0;
    if (savingsRate >= 20) {
      factors.push({ name: 'Savings Rate', score: 40, status: 'excellent' });
    } else if (savingsRate >= 10) {
      factors.push({ name: 'Savings Rate', score: 25, status: 'good' });
      score -= 15;
    } else if (savingsRate >= 0) {
      factors.push({ name: 'Savings Rate', score: 10, status: 'fair' });
      score -= 30;
    } else {
      factors.push({ name: 'Savings Rate', score: 0, status: 'poor' });
      score -= 40;
    }

    // Factor 2: Budget adherence (30 points)
    const budgets = await Budget.find({
      user: req.user._id,
      isActive: true,
      startDate: { $lte: endDate },
      endDate: { $gte: startDate }
    });

    if (budgets.length > 0) {
      const budgetAdherence = budgets.filter(b => b.spent <= b.amount).length / budgets.length;
      if (budgetAdherence >= 0.8) {
        factors.push({ name: 'Budget Adherence', score: 30, status: 'excellent' });
      } else if (budgetAdherence >= 0.6) {
        factors.push({ name: 'Budget Adherence', score: 20, status: 'good' });
        score -= 10;
      } else {
        factors.push({ name: 'Budget Adherence', score: 10, status: 'needs improvement' });
        score -= 20;
      }
    } else {
      factors.push({ name: 'Budget Adherence', score: 15, status: 'no budgets set' });
      score -= 15;
    }

    // Factor 3: Spending consistency (30 points)
    const dailyExpenses = await Transaction.aggregate([
      {
        $match: {
          user: req.user._id,
          type: 'expense',
          date: { $gte: startDate, $lte: endDate }
        }
      },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$date' } },
          total: { $sum: '$amount' }
        }
      }
    ]);

    const dailyTotals = dailyExpenses.map(d => d.total);
    const avgDaily = dailyTotals.reduce((a, b) => a + b, 0) / dailyTotals.length;
    const variance = dailyTotals.reduce((sum, val) => sum + Math.pow(val - avgDaily, 2), 0) / dailyTotals.length;
    const stdDev = Math.sqrt(variance);
    const coefficientOfVariation = avgDaily > 0 ? (stdDev / avgDaily) : 0;

    if (coefficientOfVariation < 0.5) {
      factors.push({ name: 'Spending Consistency', score: 30, status: 'very consistent' });
    } else if (coefficientOfVariation < 1) {
      factors.push({ name: 'Spending Consistency', score: 20, status: 'moderately consistent' });
      score -= 10;
    } else {
      factors.push({ name: 'Spending Consistency', score: 10, status: 'inconsistent' });
      score -= 20;
    }

    // Overall assessment
    let assessment;
    if (score >= 80) {
      assessment = 'Excellent financial health! Keep up the great work.';
    } else if (score >= 60) {
      assessment = 'Good financial health, but there\'s room for improvement.';
    } else if (score >= 40) {
      assessment = 'Fair financial health. Consider reviewing your budget and spending habits.';
    } else {
      assessment = 'Financial health needs attention. Focus on increasing savings and reducing expenses.';
    }

    res.json({
      success: true,
      data: {
        score: Math.max(0, score),
        grade: score >= 80 ? 'A' : score >= 60 ? 'B' : score >= 40 ? 'C' : 'D',
        assessment,
        factors,
        metrics: {
          monthlyIncome: income,
          monthlyExpense: expense,
          savingsRate: savingsRate.toFixed(1),
          balance: income - expense
        }
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

module.exports = router;