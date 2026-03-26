const mongoose = require('mongoose');
const expenseSchema = new mongoose.Schema({
  userId: { type:mongoose.Schema.Types.ObjectId, ref:'User' },
  title: String,
  amount: Number,
  category: String,
  paymentType: { type:String, enum:['online','offline'], default:'online' },
  type: { type:String, enum:['expense','income'], default:'expense' },
  date: { type:Date, default:Date.now }
});
module.exports = mongoose.model('Expense', expenseSchema);