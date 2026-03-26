const mongoose = require('mongoose');
const userSchema = new mongoose.Schema({
  name: String,
  email: { type:String, unique:true },
  password: String,
  phone: String,
  avatar: String,
  otp: String,
  otpExpires: Date,
  verified: { type:Boolean, default:false },
  balance: { type:Number, default:0 },
  totalIncome: { type:Number, default:0 }
});
module.exports = mongoose.model('User', userSchema);