const express = require('express');
const router = express.Router();
const { recordView, getUserViews, getMyViews } = require('../controllers/viewsController');
const { protect, admin } = require('../middlewares/authMiddleware');

router.post('/', protect, recordView);
router.get('/me', protect, getMyViews);
router.get('/user/:userId', protect, admin, getUserViews);

module.exports = router;
